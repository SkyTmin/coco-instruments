// Merging two versions of one stored key after a write conflict (v2.173).
//
// The server keeps a revision per key; a write based on an old revision is
// refused with the current value. The client then merges three versions:
//   base   — what this device last saw on the server (may be unknown),
//   local  — what this device wants to write (its latest edit),
//   remote — what the server holds now (another device, or a newer session).
//
// Personal data blobs are objects whose fields are mostly arrays of records
// with an `id` (and usually `updatedAt`). Those arrays are merged record by
// record, so an edit on each device survives. Anything else is "opaque" and is
// taken whole from one side.

type Rec = { id: string; updatedAt?: unknown };
type Obj = Record<string, unknown>;

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => deepEqual(v, bb[i]));
  }
  const ao = a as Obj;
  const bo = b as Obj;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  return ak.length === bk.length && ak.every((k) => deepEqual(ao[k], bo[k]));
}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isRecArray(v: unknown): v is Rec[] {
  return (
    Array.isArray(v) &&
    v.every((r) => isObj(r) && typeof (r as Obj).id === 'string' && (r as Obj).id !== '')
  );
}

function stamp(r: Rec): number {
  const u = r.updatedAt;
  if (typeof u === 'number' && Number.isFinite(u)) return u;
  if (typeof u === 'string') {
    const t = Date.parse(u);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
}

/**
 * Merge two arrays of records by id. A record changed on one side only takes
 * that side; changed on both — the newer `updatedAt` wins, a tie keeps the
 * local one (this device's latest edit). A record deleted on one side stays
 * deleted unless the other side changed it since the base. Without a base
 * (unknown) nothing counts as deleted: the result is the union.
 */
export function mergeRecords(base: Rec[] | undefined, local: Rec[], remote: Rec[]): Rec[] {
  const b = new Map((base ?? []).map((r) => [r.id, r]));
  const l = new Map(local.map((r) => [r.id, r]));
  const v = new Map(remote.map((r) => [r.id, r]));
  const pick = (id: string): Rec | null => {
    const lr = l.get(id);
    const vr = v.get(id);
    const br = base ? b.get(id) : undefined;
    if (lr && vr) {
      if (deepEqual(lr, vr)) return lr;
      if (br) {
        if (deepEqual(lr, br)) return vr;
        if (deepEqual(vr, br)) return lr;
      }
      return stamp(vr) > stamp(lr) ? vr : lr;
    }
    if (lr) {
      // Missing on the server: deleted there if it was in the base.
      if (br && deepEqual(lr, br)) return null;
      return lr;
    }
    if (vr) {
      // Missing here: deleted on this device if it was in the base.
      if (br && deepEqual(vr, br)) return null;
      return vr;
    }
    return null;
  };
  const out: Rec[] = [];
  const seen = new Set<string>();
  for (const r of local) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const m = pick(r.id);
    if (m) out.push(m);
  }
  for (const r of remote) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const m = pick(r.id);
    if (m) out.push(m);
  }
  return out;
}

/** One field taken whole: whichever side changed since the base; both — `prefer`. */
function pickWhole(
  b: unknown,
  l: unknown,
  v: unknown,
  hasBase: boolean,
  prefer: 'local' | 'remote',
) {
  if (deepEqual(l, v)) return l;
  if (hasBase) {
    if (deepEqual(l, b)) return v;
    if (deepEqual(v, b)) return l;
  }
  return prefer === 'local' ? l : v;
}

/**
 * Merge a personal-data blob (an object with record arrays). Record arrays are
 * merged by id; other fields are taken whole from the side that changed them,
 * the local side when both did.
 */
export function mergeBlob(base: unknown, local: unknown, remote: unknown): unknown {
  if (remote === null || remote === undefined) return local;
  if (local === null || local === undefined) return remote;
  if (isRecArray(local) && isRecArray(remote)) {
    return mergeRecords(isRecArray(base) ? base : undefined, local, remote);
  }
  if (!isObj(local) || !isObj(remote)) {
    return pickWhole(base, local, remote, base !== undefined, 'local');
  }
  const hasBase = isObj(base);
  const b = (hasBase ? base : {}) as Obj;
  const out: Obj = {};
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
  for (const k of keys) {
    const lv = local[k];
    const vv = remote[k];
    if (lv === undefined) {
      out[k] = vv;
      continue;
    }
    if (vv === undefined) {
      out[k] = lv;
      continue;
    }
    if (isRecArray(lv) && isRecArray(vv)) {
      const bv = hasBase && isRecArray(b[k]) ? (b[k] as Rec[]) : hasBase ? [] : undefined;
      out[k] = mergeRecords(bv, lv, vv);
    } else {
      out[k] = pickWhole(b[k], lv, vv, hasBase && k in b, 'local');
    }
  }
  return out;
}

/** Keys holding personal records — merged by id. Everything else is opaque. */
const MERGEABLE = /^(finance|notes|people|wardrobe|camera|calculator)\./;

export function isMergeableKey(key: string): boolean {
  return MERGEABLE.test(key);
}

/**
 * Resolve a conflict for one key.
 * - Personal records: merged (see `mergeBlob`).
 * - Opaque values (game saves, settings): taken whole. When this device's copy
 *   came from the offline cache (`stale`), the server wins — that is exactly
 *   the «old phone overwrites everything» case. Otherwise this device's latest
 *   write wins, as before.
 */
export function resolveConflict(
  key: string,
  base: unknown,
  local: unknown,
  remote: unknown,
  stale: boolean,
): unknown {
  if (isMergeableKey(key)) return mergeBlob(base, local, remote);
  if (remote === null || remote === undefined) return local;
  return pickWhole(base, local, remote, base !== undefined, stale ? 'remote' : 'local');
}
