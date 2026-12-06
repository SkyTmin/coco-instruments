// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tma.js/sdk-react', () => ({ cloudStorage: { isSupported: () => false } }));
const toasts: string[] = [];
vi.mock('@/components/Toast', () => ({ showToast: (t: string) => toasts.push(t) }));
vi.mock('@/lib/sync-status', () => ({ reportSyncStatus: () => {} }));

import {
  __flushForTests,
  __resetSyncForTests,
  LocalStorageImpl,
  onRemoteChange,
  ServerStorage,
  setServerAuth,
} from '@/lib/storage';
import { mergeBlob, mergeRecords, resolveConflict } from '@/lib/sync-merge';

// ---------------------------------------------------------------------------
// A fake /api/store with revs — the same rules as app.js.
// ---------------------------------------------------------------------------
const server = new Map<string, { value: unknown; rev: number }>();
let online = true;
const writes: Array<{ key: string; value: unknown; baseRev?: number }> = [];

function json(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

beforeEach(() => {
  server.clear();
  writes.length = 0;
  toasts.length = 0;
  online = true;
  localStorage.clear();
  __resetSyncForTests();
  setServerAuth('init');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (!online) throw new TypeError('offline');
      const body = JSON.parse(String(init.body));
      if (path === '/api/store/get') {
        const values: Record<string, unknown> = {};
        const revs: Record<string, number> = {};
        for (const k of body.keys) {
          values[k] = server.get(k)?.value ?? null;
          revs[k] = server.get(k)?.rev ?? 0;
        }
        return json(200, { ok: true, values, revs });
      }
      if (path === '/api/store/set') {
        writes.push({ key: body.key, value: body.value, baseRev: body.baseRev });
        const cur = server.get(body.key) ?? { value: null, rev: 0 };
        if (body.baseRev !== undefined && body.baseRev !== cur.rev) {
          return json(409, { error: 'conflict', rev: cur.rev, value: cur.value });
        }
        server.set(body.key, { value: body.value, rev: cur.rev + 1 });
        return json(200, { ok: true, rev: cur.rev + 1 });
      }
      return json(200, { ok: true });
    }),
  );
});

const P = 'people.items';
const person = (id: string, name: string, updatedAt = 1) => ({ id, name, updatedAt });

function fresh() {
  return new ServerStorage(new LocalStorageImpl(), null);
}

describe('sync-merge', () => {
  it('merges records by id: each side keeps its own edit', () => {
    const base = [person('a', 'A'), person('b', 'B')];
    const local = [person('a', 'A2', 5), person('b', 'B')];
    const remote = [person('a', 'A'), person('b', 'B3', 6)];
    expect(mergeRecords(base, local, remote)).toEqual([person('a', 'A2', 5), person('b', 'B3', 6)]);
  });

  it('both edited one record → newer updatedAt wins, tie → local', () => {
    const base = [person('a', 'A')];
    expect(mergeRecords(base, [person('a', 'L', 5)], [person('a', 'R', 9)])).toEqual([
      person('a', 'R', 9),
    ]);
    expect(mergeRecords(base, [person('a', 'L', 5)], [person('a', 'R', 5)])).toEqual([
      person('a', 'L', 5),
    ]);
  });

  it('deletion on one side sticks unless the other side edited the record', () => {
    const base = [person('a', 'A'), person('b', 'B')];
    // Server deleted b, local untouched → b gone. Local deleted a, server untouched → a gone.
    expect(mergeRecords(base, [person('b', 'B')], [person('a', 'A')])).toEqual([]);
    // Server deleted b, but local edited it → kept.
    expect(mergeRecords(base, [person('a', 'A'), person('b', 'B2', 3)], [person('a', 'A')])).toEqual([
      person('a', 'A'),
      person('b', 'B2', 3),
    ]);
  });

  it('without a base nothing counts as deleted (union)', () => {
    expect(mergeRecords(undefined, [person('a', 'A')], [person('b', 'B')])).toEqual([
      person('a', 'A'),
      person('b', 'B'),
    ]);
  });

  it('merges a whole people blob field by field', () => {
    const base = { version: 1, people: [person('a', 'A')], gifts: [] };
    const local = { version: 1, people: [person('a', 'A')], gifts: [{ id: 'g', updatedAt: 2 }] };
    const remote = { version: 1, people: [person('a', 'A'), person('n', 'New')], gifts: [] };
    expect(mergeBlob(base, local, remote)).toEqual({
      version: 1,
      people: [person('a', 'A'), person('n', 'New')],
      gifts: [{ id: 'g', updatedAt: 2 }],
    });
  });

  it('opaque values: stale offline copy loses to the server, a fresh edit wins', () => {
    expect(resolveConflict('prison.state', undefined, { c: 1 }, { c: 9 }, true)).toEqual({ c: 9 });
    expect(resolveConflict('prison.state', { c: 0 }, { c: 1 }, { c: 9 }, false)).toEqual({ c: 1 });
    expect(resolveConflict('prison.state', { c: 0 }, { c: 0 }, { c: 9 }, false)).toEqual({ c: 9 });
  });
});

describe('ServerStorage with revs', () => {
  it('sends baseRev and learns the new rev', async () => {
    server.set(P, { value: { people: [] }, rev: 4 });
    const s = fresh();
    await s.get(P);
    await s.set(P, { people: [person('a', 'A')] });
    await __flushForTests();
    expect(writes[0].baseRev).toBe(4);
    expect(server.get(P)?.rev).toBe(5);
  });

  it('409 → merges instead of overwriting, keeps the local edit, notifies', async () => {
    server.set(P, { value: { people: [person('a', 'A')] }, rev: 1 });
    const s = fresh();
    await s.get(P);
    // Another device adds b meanwhile.
    server.set(P, { value: { people: [person('a', 'A'), person('b', 'B', 2)] }, rev: 2 });
    const seen: string[][] = [];
    onRemoteChange((k) => seen.push(k));
    await s.set(P, { people: [person('a', 'A-mine', 3)] });
    await __flushForTests();
    expect(server.get(P)?.value).toEqual({
      people: [person('a', 'A-mine', 3), person('b', 'B', 2)],
    });
    expect(server.get(P)?.rev).toBe(3);
    await new Promise((r) => setTimeout(r, 450));
    expect(toasts).toContain('Данные обновились на другом устройстве');
    expect(seen).toEqual([[P]]);
    // The app re-reads: gets the merged value.
    expect(await s.get(P)).toEqual({ people: [person('a', 'A-mine', 3), person('b', 'B', 2)] });
  });

  it('offline start with an old cache: nothing is sent until compared with the server', async () => {
    // Last session synced rev 1 with one person.
    server.set(P, { value: { people: [person('a', 'A')] }, rev: 1 });
    let s = fresh();
    await s.get(P);
    // Another device adds a lot (rev 2). This phone starts offline next time.
    server.set(P, {
      value: { people: [person('a', 'A'), person('b', 'B'), person('c', 'C')] },
      rev: 2,
    });
    __resetSyncForTests();
    online = false;
    s = fresh();
    const local = (await s.get<{ people: unknown[] }>(P))!;
    expect(local.people).toHaveLength(1);
    // A small edit offline.
    await s.set(P, { people: [person('a', 'A'), person('d', 'D', 9)] });
    await __flushForTests();
    expect(writes).toHaveLength(0);
    online = true;
    await __flushForTests();
    expect(server.get(P)?.value).toEqual({
      people: [person('a', 'A'), person('d', 'D', 9), person('b', 'B'), person('c', 'C')],
    });
  });

  it('offline start with an EMPTY cache never wipes the server', async () => {
    server.set(P, { value: { people: [person('a', 'A'), person('b', 'B')] }, rev: 7 });
    online = false;
    const s = fresh();
    expect(await s.get(P)).toBeNull();
    await s.set(P, { people: [person('x', 'X', 1)] });
    online = true;
    await __flushForTests();
    // No rev known → compared first → merged, nothing lost.
    expect(server.get(P)?.value).toEqual({
      people: [person('x', 'X', 1), person('a', 'A'), person('b', 'B')],
    });
  });

  it('a game save loaded from a stale offline cache does not overwrite the server', async () => {
    const G = 'prison.state';
    server.set(G, { value: { coins: 10 }, rev: 1 });
    let s = fresh();
    await s.get(G);
    server.set(G, { value: { coins: 500 }, rev: 2 });
    __resetSyncForTests();
    online = false;
    s = fresh();
    await s.get(G);
    await s.set(G, { coins: 11 });
    online = true;
    await __flushForTests();
    expect(server.get(G)?.value).toEqual({ coins: 500 });
  });

  it('a beacon on close carries baseRev; a refused one is merged on the next launch', async () => {
    server.set(P, { value: { people: [person('a', 'A')] }, rev: 1 });
    const s = fresh();
    await s.get(P);
    const sent: Blob[] = [];
    const fakeFetch = globalThis.fetch;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    vi.stubGlobal('navigator', {
      sendBeacon: (_u: string, b: Blob) => {
        sent.push(b);
        return true; // accepted by the browser, but the server will refuse it
      },
    });
    await s.set(P, { people: [person('a', 'A'), person('z', 'Z', 4)] });
    expect(sent).toHaveLength(1);
    const text = await new Promise<string>((res) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.readAsText(sent[0]);
    });
    expect(JSON.parse(text).baseRev).toBe(1);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    vi.unstubAllGlobals();
    // Meanwhile another device wrote — the beacon got 409. Next launch:
    server.set(P, { value: { people: [person('a', 'A'), person('b', 'B', 2)] }, rev: 2 });
    __resetSyncForTests();
    vi.stubGlobal('fetch', fakeFetch);
    const s2 = fresh();
    const got = await s2.get<{ people: unknown[] }>(P);
    expect(got?.people).toEqual([person('a', 'A'), person('z', 'Z', 4), person('b', 'B', 2)]);
  });
});
