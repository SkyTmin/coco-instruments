import { cloudStorage } from '@tma.js/sdk-react';

import { reportSyncStatus } from '@/lib/sync-status';
import { showToast } from '@/components/Toast';
import { deepEqual, resolveConflict } from '@/lib/sync-merge';

// ---------------------------------------------------------------------------
// Persistence abstraction.
// Inside Telegram (production) → Telegram CloudStorage (synced to the user's
// account across devices). In the browser / dev → localStorage.
// CloudStorage limits handled: key names must match [A-Za-z0-9_-], and each
// value is capped (~4 KB), so large blobs are transparently chunked.
// ---------------------------------------------------------------------------

export interface Storage {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export const STORAGE_KEYS = {
  expenses: 'finance.expenses',
  savings: 'finance.savings',
  recurring: 'finance.recurring',
  lists: 'finance.lists',
  reminders: 'finance.reminders',
  transactions: 'finance.transactions',
  income: 'finance.income',
  salaryTemplates: 'finance.salarytpl',
  notes: 'notes.items',
  people: 'people.items',
  calculator: 'calculator.items',
  wardrobe: 'wardrobe.items',
  outfits: 'wardrobe.outfits',
  collections: 'wardrobe.collections',
  inspiration: 'wardrobe.inspiration',
  fitting: 'wardrobe.fitting',
  wishlist: 'wardrobe.wishlist',
  sizes: 'wardrobe.sizes',
  camera: 'camera.items',
  slots: 'slots.state',
  prison: 'prison.state',
  forest: 'forest.state',
  dungeon: 'dungeon.state',
  fishing: 'fishing.state',
  meta: 'app.meta',
} as const;

/** CloudStorage key names allow only [A-Za-z0-9_-]; sanitize logical keys. */
function sanitize(key: string): string {
  return key.replace(/[^A-Za-z0-9_-]/g, '_');
}

const CHUNK_SIZE = 4000; // stay safely under Telegram's per-value limit

export class LocalStorageImpl implements Storage {
  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = window.localStorage.getItem(sanitize(key));
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
  async set<T>(key: string, value: T): Promise<void> {
    window.localStorage.setItem(sanitize(key), JSON.stringify(value));
  }
  async remove(key: string): Promise<void> {
    window.localStorage.removeItem(sanitize(key));
  }
  async keys(): Promise<string[]> {
    return Object.keys(window.localStorage);
  }
}

interface Manifest {
  chunks: number;
}

function parseManifest(raw: string): Manifest | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as Manifest;
    return typeof m.chunks === 'number' ? m : null;
  } catch {
    return null;
  }
}

class CloudStorageImpl implements Storage {
  async get<T>(key: string): Promise<T | null> {
    const sk = sanitize(key);
    const manifest = parseManifest(await cloudStorage.getItem(sk));
    if (!manifest || manifest.chunks <= 0) return null;
    const chunkKeys = Array.from({ length: manifest.chunks }, (_, i) => `${sk}__${i}`);
    const map = await cloudStorage.getItems(chunkKeys);
    const joined = chunkKeys.map((k) => map[k] ?? '').join('');
    try {
      return JSON.parse(joined) as T;
    } catch {
      return null;
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    const sk = sanitize(key);
    const str = JSON.stringify(value);
    const parts: string[] = [];
    for (let i = 0; i < str.length; i += CHUNK_SIZE) parts.push(str.slice(i, i + CHUNK_SIZE));
    if (parts.length === 0) parts.push('');

    const oldManifest = parseManifest(await cloudStorage.getItem(sk).catch(() => ''));
    const oldChunks = oldManifest?.chunks ?? 0;

    for (let i = 0; i < parts.length; i++) {
      await cloudStorage.setItem(`${sk}__${i}`, parts[i]);
    }
    await cloudStorage.setItem(sk, JSON.stringify({ chunks: parts.length } satisfies Manifest));

    // Remove any now-stale higher-index chunks from a previous larger value.
    for (let i = parts.length; i < oldChunks; i++) {
      await cloudStorage.deleteItem(`${sk}__${i}`).catch(() => {});
    }
  }

  async remove(key: string): Promise<void> {
    const sk = sanitize(key);
    const manifest = parseManifest(await cloudStorage.getItem(sk).catch(() => ''));
    const chunks = manifest?.chunks ?? 0;
    const keys = [sk, ...Array.from({ length: chunks }, (_, i) => `${sk}__${i}`)];
    await cloudStorage.deleteItem(keys).catch(() => {});
  }

  async keys(): Promise<string[]> {
    const all = await cloudStorage.getKeys();
    return all.filter((k) => !k.includes('__'));
  }
}

// ---------------------------------------------------------------------------
// Server-backed storage. The source of truth is the VPS (POST /api/store/*,
// authenticated by Telegram initData), which never loses data the way the
// webview's localStorage can and isn't subject to CloudStorage's tiny limits.
// localStorage is kept as an instant offline cache; existing CloudStorage data
// is migrated to the server on first read.
// ---------------------------------------------------------------------------
// Auth for server requests. Inside Telegram → Mini App initData (sent in the
// body). On the website → a session cookie (set by /api/auth/telegram), sent
// automatically with credentials:'include'. Both resolve to the same user id.
type ServerAuth = { kind: 'telegram'; initData: string } | { kind: 'web' } | null;
let auth: ServerAuth = null;

/** Provide the Telegram initData so app data can persist on the server. */
export function setServerAuth(rawInitData: string | undefined): void {
  auth = rawInitData ? { kind: 'telegram', initData: rawInitData } : null;
}

/** Website (browser) auth: rely on the session cookie instead of initData. */
export function setWebAuth(): void {
  auth = { kind: 'web' };
}

/** The Telegram initData used to authenticate server requests (uploads, store). */
export function getServerAuth(): string | undefined {
  return auth?.kind === 'telegram' ? auth.initData : undefined;
}

/** Whether server-backed storage is active (Telegram initData or website cookie). */
function serverActive(): boolean {
  return auth !== null;
}

/** Attach initData in Telegram mode; in web mode the cookie carries the identity. */
function withAuth(body: Record<string, unknown>): Record<string, unknown> {
  return auth?.kind === 'telegram' ? { initData: auth.initData, ...body } : { ...body };
}

class StoreHttpError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    super(`store-${status}`);
  }
}

async function serverCall<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(withAuth(body)),
  });
  if (!res.ok) {
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* no body */
    }
    throw new StoreHttpError(res.status, data);
  }
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Revisions (v2.173). The server keeps a rev per key; every write says which
// rev it was based on (`baseRev`) and is refused with 409 + the current value
// if someone wrote since. Then we merge (`sync-merge.ts`), keep the merge
// queued on top of the new rev, and tell the app to re-read its data.
//
// Persisted in localStorage (`__coco_sync`):
//   revs  — the server rev this device's cached copy is based on;
//   dirty — keys whose cached copy holds a local edit the server hasn't
//           confirmed yet (e.g. a sendBeacon on close whose fate is unknown).
// In memory:
//   base  — the last value seen on the server (for a 3-way merge);
//   stale — keys whose value came from the offline cache: they are NOT sent
//           until we have compared with the server.
// ---------------------------------------------------------------------------
const SYNC_META = '__coco_sync';
interface SyncMeta {
  revs: Record<string, number>;
  dirty: Record<string, 1>;
}
let meta: SyncMeta | null = null;

function syncMeta(): SyncMeta {
  if (meta) return meta;
  meta = { revs: {}, dirty: {} };
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SYNC_META) : null;
    if (raw) {
      const m = JSON.parse(raw) as Partial<SyncMeta>;
      if (m && typeof m === 'object') {
        meta = { revs: { ...(m.revs ?? {}) }, dirty: { ...(m.dirty ?? {}) } };
      }
    }
  } catch {
    /* start clean */
  }
  return meta;
}

function saveMeta(): void {
  try {
    localStorage.setItem(SYNC_META, JSON.stringify(syncMeta()));
  } catch {
    /* quota — revs are an optimisation, the server still guards writes */
  }
}

function setRev(key: string, rev: number): void {
  syncMeta().revs[key] = rev;
  saveMeta();
}

function setDirty(key: string, on: boolean): void {
  const m = syncMeta();
  if (on === !!m.dirty[key]) return;
  if (on) m.dirty[key] = 1;
  else delete m.dirty[key];
  saveMeta();
}

const baseValues = new Map<string, unknown>();
const staleKeys = new Set<string>();

// App-level listeners: called after a conflict was merged, so the app can
// re-read the affected keys (the store re-hydrates).
type RemoteListener = (keys: string[]) => void;
const remoteListeners = new Set<RemoteListener>();
export function onRemoteChange(fn: RemoteListener): () => void {
  remoteListeners.add(fn);
  return () => remoteListeners.delete(fn);
}

let changedKeys: string[] = [];
let notifyTimer: ReturnType<typeof setTimeout> | null = null;
function notifyRemote(key: string): void {
  if (!changedKeys.includes(key)) changedKeys.push(key);
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    const keys = changedKeys;
    changedKeys = [];
    showToast('Данные обновились на другом устройстве');
    remoteListeners.forEach((fn) => {
      try {
        fn(keys);
      } catch {
        /* a listener must not break sync */
      }
    });
  }, 400);
}

// The cache used by the queue (set by ServerStorage) — to keep it in step.
let queueCache: Storage | null = null;

/**
 * The server holds `remote` at `rev`, but this device wanted to write `local`.
 * Merge, rebase the pending write on `rev`, update the cache and tell the app.
 */
function applyConflict(key: string, local: unknown, remote: unknown, rev: number): unknown {
  const base = baseValues.has(key) ? baseValues.get(key) : undefined;
  // A newer local write may have been queued meanwhile — merge that one.
  const mine = pendingWrites.has(key) ? pendingWrites.get(key) : local;
  const merged = resolveConflict(key, base, mine, remote, staleKeys.has(key));
  staleKeys.delete(key);
  baseValues.set(key, remote);
  setRev(key, rev);
  if (deepEqual(merged, remote)) {
    pendingWrites.delete(key);
    setDirty(key, false);
  } else {
    pendingWrites.set(key, merged);
    setDirty(key, true);
  }
  if (queueCache) void queueCache.set(key, merged).catch(() => {});
  if (!deepEqual(merged, mine)) notifyRemote(key);
  return merged;
}

/** Fetch one key from the server: value and rev. */
async function fetchRemote(key: string): Promise<{ value: unknown; rev: number }> {
  const { values, revs } = await serverCall<{
    values: Record<string, unknown>;
    revs?: Record<string, number>;
  }>('/api/store/get', { keys: [key] });
  return { value: values?.[key] ?? null, rev: Number(revs?.[key] ?? 0) || 0 };
}

// ---------------------------------------------------------------------------
// Pending-writes queue: server writes are queued and retried with backoff, so
// a flaky network can't silently drop data. Latest value per key wins (a newer
// set() simply replaces the queued value). Status is reported for the
// SyncIndicator; after 3 consecutive failures the user is told via a toast,
// while retries keep going in the background.
// ---------------------------------------------------------------------------
const pendingWrites = new Map<string, unknown>();
let flushing = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveFailures = 0;
let inErrorState = false;

function reportPending(): void {
  const n = pendingWrites.size;
  if (n === 0) {
    consecutiveFailures = 0;
    if (inErrorState) {
      inErrorState = false;
      showToast('Данные сохранены');
    }
    reportSyncStatus('idle', 0);
  } else {
    reportSyncStatus(consecutiveFailures >= 3 ? 'error' : 'saving', n);
  }
}

function scheduleFlush(delayMs = 0): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushPending();
  }, delayMs);
}

/**
 * Before the first write of a key whose copy came from the offline cache (or
 * whose server rev this device never learned), compare with the server.
 * Returns false when the queued value was replaced by a merge (send it next
 * round) — true when the queued value can go as is.
 */
async function reconcile(key: string, value: unknown): Promise<boolean> {
  const known = syncMeta().revs[key];
  if (!staleKeys.has(key) && known !== undefined) return true;
  const remote = await fetchRemote(key);
  if (remote.value === null) {
    // Nothing on the server (or it was removed): our copy goes up as is.
    setRev(key, remote.rev);
    staleKeys.delete(key);
    return true;
  }
  if (known !== undefined && remote.rev === known) {
    // Nobody wrote since our copy was synced — safe to send.
    baseValues.set(key, remote.value);
    staleKeys.delete(key);
    return true;
  }
  applyConflict(key, value, remote.value, remote.rev);
  return false;
}

async function flushPending(): Promise<void> {
  if (flushing || !serverActive()) return;
  flushing = true;
  try {
    while (pendingWrites.size > 0) {
      const [key, value] = pendingWrites.entries().next().value as [string, unknown];
      try {
        if (!(await reconcile(key, value))) continue;
        const sent = pendingWrites.get(key);
        if (sent === undefined) continue;
        const baseRev = syncMeta().revs[key] ?? 0;
        const res = await serverCall<{ rev?: number }>('/api/store/set', {
          key,
          value: sent,
          baseRev,
        });
        if (typeof res.rev === 'number') setRev(key, res.rev);
        baseValues.set(key, sent);
        // Drop only if it wasn't replaced by a newer value while in flight.
        if (pendingWrites.get(key) === sent) {
          pendingWrites.delete(key);
          setDirty(key, false);
        }
        consecutiveFailures = 0;
        reportPending();
      } catch (err) {
        if (err instanceof StoreHttpError && err.status === 409) {
          const body = (err.body ?? {}) as { value?: unknown; rev?: number };
          const local = pendingWrites.get(key);
          if (local !== undefined) {
            applyConflict(key, local, body.value ?? null, Number(body.rev ?? 0) || 0);
          }
          reportPending();
          continue;
        }
        consecutiveFailures += 1;
        if (consecutiveFailures === 3 && !inErrorState) {
          inErrorState = true;
          showToast('Не удалось сохранить — повторяю…', 'error');
        }
        reportPending();
        // Backoff: 1s → 3s → 9s → 27s, capped at 30s.
        const delay = Math.min(1000 * 3 ** Math.min(consecutiveFailures - 1, 3), 30_000);
        scheduleFlush(delay);
        return;
      }
    }
    reportPending();
  } finally {
    flushing = false;
  }
}

// Re-kick the queue when connectivity or visibility returns.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (pendingWrites.size) scheduleFlush();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && pendingWrites.size) scheduleFlush();
  });
}

export class ServerStorage implements Storage {
  constructor(
    private cache: Storage,
    private migrate: Storage | null,
  ) {
    queueCache = cache;
  }

  async get<T>(key: string): Promise<T | null> {
    // A write still waiting for the server is this device's newest value.
    if (pendingWrites.has(key)) return pendingWrites.get(key) as T;
    if (serverActive()) {
      let remote: { value: unknown; rev: number };
      try {
        remote = await fetchRemote(key);
      } catch {
        // Offline / server error → best available local copy. It may be old:
        // it is not sent anywhere until compared with the server (`stale`).
        const local =
          (await this.cache.get<T>(key)) ?? (this.migrate ? await this.migrate.get<T>(key) : null);
        if (local !== null) staleKeys.add(key);
        return local;
      }
      staleKeys.delete(key);
      if (pendingWrites.has(key)) return pendingWrites.get(key) as T;
      const m = syncMeta();
      const cached = await this.cache.get<T>(key);
      if (m.dirty[key] && cached !== null) {
        // The last session ended with an unconfirmed local edit (beacon on close).
        if (deepEqual(cached, remote.value)) {
          setDirty(key, false);
        } else if (remote.value === null || m.revs[key] === remote.rev) {
          // The server didn't change since: our edit is the newest — resend it.
          baseValues.set(key, remote.value);
          setRev(key, remote.rev);
          pendingWrites.set(key, cached);
          reportPending();
          scheduleFlush();
          return cached;
        } else {
          baseValues.delete(key); // the base of that edit is unknown
          const merged = applyConflict(key, cached, remote.value, remote.rev);
          reportPending();
          scheduleFlush();
          return merged as T;
        }
      }
      if (remote.value !== null) {
        baseValues.set(key, remote.value);
        setRev(key, remote.rev);
        void this.cache.set(key, remote.value).catch(() => {});
        return remote.value as T;
      }
      setRev(key, remote.rev);
      // Server has nothing yet — migrate from CloudStorage / localStorage once.
      const fallback = (this.migrate ? await this.migrate.get<T>(key) : null) ?? cached;
      if (fallback !== null) {
        baseValues.set(key, null);
        pendingWrites.set(key, fallback);
        setDirty(key, true);
        reportPending();
        scheduleFlush();
        void this.cache.set(key, fallback).catch(() => {});
      }
      return fallback;
    }
    return (this.migrate ? await this.migrate.get<T>(key) : null) ?? (await this.cache.get<T>(key));
  }

  async set<T>(key: string, value: T): Promise<void> {
    await this.cache.set(key, value).catch(() => {});
    if (serverActive()) {
      setDirty(key, true);
      const rev = syncMeta().revs[key];
      // When the app is being hidden/closed, a normal fetch may be killed —
      // sendBeacon is delivered reliably by the browser. Only for a key we have
      // compared with the server: the beacon carries baseRev, and a refused
      // beacon is caught next launch by the `dirty` flag.
      if (
        rev !== undefined &&
        !staleKeys.has(key) &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden' &&
        typeof navigator !== 'undefined' &&
        navigator.sendBeacon
      ) {
        try {
          const blob = new Blob([JSON.stringify(withAuth({ key, value, baseRev: rev }))], {
            type: 'application/json',
          });
          if (navigator.sendBeacon('/api/store/set', blob)) {
            // The beacon carries the latest value — any queued older one is stale.
            pendingWrites.delete(key);
            reportPending();
            return;
          }
        } catch {
          /* fall through to the queue */
        }
      }
      pendingWrites.set(key, value);
      reportPending();
      scheduleFlush();
    } else if (this.migrate) {
      await this.migrate.set(key, value).catch(() => {});
    }
  }

  async remove(key: string): Promise<void> {
    await this.cache.remove(key).catch(() => {});
    if (serverActive()) {
      pendingWrites.delete(key);
      setDirty(key, false);
      try {
        const res = await serverCall<{ rev?: number }>('/api/store/remove', { key });
        if (typeof res.rev === 'number') setRev(key, res.rev);
        baseValues.set(key, null);
      } catch {
        /* best effort, as before */
      }
    } else if (this.migrate) {
      await this.migrate.remove(key).catch(() => {});
    }
  }

  async keys(): Promise<string[]> {
    return this.cache.keys();
  }
}

/** Test hook: forget all in-memory sync state. */
export function __resetSyncForTests(): void {
  meta = null;
  baseValues.clear();
  staleKeys.clear();
  pendingWrites.clear();
  changedKeys = [];
  if (notifyTimer) clearTimeout(notifyTimer);
  notifyTimer = null;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  flushing = false;
  consecutiveFailures = 0;
  inErrorState = false;
}

/** Test hook: run the queue now and wait for it. */
export async function __flushForTests(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  await flushPending();
}

let cached: Storage | null = null;

/** Returns the active storage backend (memoized). */
export function getStorage(): Storage {
  if (cached) return cached;
  // In dev we run against the mocked Telegram env — plain localStorage.
  if (import.meta.env.DEV) {
    cached = new LocalStorageImpl();
    return cached;
  }
  let cloudOk = false;
  try {
    cloudOk = cloudStorage.isSupported();
  } catch {
    cloudOk = false;
  }
  // Server is the source of truth; localStorage caches; CloudStorage (if any)
  // is read once to migrate a returning user's existing data.
  cached = new ServerStorage(new LocalStorageImpl(), cloudOk ? new CloudStorageImpl() : null);
  return cached;
}
