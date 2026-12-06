// Отмена удаления (v2.178): удаление запоминает, что и откуда вынуто,
// а «Отменить» возвращает записи на прежние места. Запись, которая за эти
// секунды снова появилась (тот же id), второй раз не добавляется.

export interface Removed<T> {
  item: T;
  index: number;
}

/** Split a list: what stays, and what was taken out with its position. */
export function takeOut<T>(
  list: T[],
  pick: (item: T) => boolean,
): { kept: T[]; removed: Removed<T>[] } {
  const kept: T[] = [];
  const removed: Removed<T>[] = [];
  list.forEach((item, index) => {
    if (pick(item)) removed.push({ item, index });
    else kept.push(item);
  });
  return { kept, removed };
}

/** Put records back at their old positions (by id; already present → skipped). */
export function putBack<T extends { id: string }>(list: T[], removed: Removed<T>[]): T[] {
  if (!removed.length) return list;
  const have = new Set(list.map((x) => x.id));
  const out = list.slice();
  for (const r of [...removed].sort((a, b) => a.index - b.index)) {
    if (have.has(r.item.id)) continue;
    have.add(r.item.id);
    out.splice(Math.min(r.index, out.length), 0, r.item);
  }
  return out;
}

/** Ids taken out of a container's id list (outfit/collection items). */
export interface RemovedRef {
  ownerId: string;
  index: number;
}

/** Remove `id` from every owner's `itemIds`, remembering where it was. */
export function takeRefs<O extends { id: string; itemIds: string[] }>(
  owners: O[],
  id: string,
): { owners: O[]; refs: RemovedRef[] } {
  const refs: RemovedRef[] = [];
  const next = owners.map((o) => {
    const index = o.itemIds.indexOf(id);
    if (index < 0) return o;
    refs.push({ ownerId: o.id, index });
    return { ...o, itemIds: o.itemIds.filter((x) => x !== id) };
  });
  return { owners: refs.length ? next : owners, refs };
}

/** Put `id` back into the owners it was taken from (if they still exist). */
export function putRefs<O extends { id: string; itemIds: string[] }>(
  owners: O[],
  id: string,
  refs: RemovedRef[],
): O[] {
  if (!refs.length) return owners;
  const at = new Map(refs.map((r) => [r.ownerId, r.index]));
  return owners.map((o) => {
    const index = at.get(o.id);
    if (index === undefined || o.itemIds.includes(id)) return o;
    const itemIds = o.itemIds.slice();
    itemIds.splice(Math.min(index, itemIds.length), 0, id);
    return { ...o, itemIds };
  });
}
