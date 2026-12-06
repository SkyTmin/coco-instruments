import { describe, expect, it } from 'vitest';
import { putBack, putRefs, takeOut, takeRefs } from './undo';

const r = (id: string) => ({ id });

describe('отмена удаления (v2.178)', () => {
  it('takeOut + putBack returns records to their places', () => {
    const list = [r('a'), r('b'), r('c'), r('d')];
    const { kept, removed } = takeOut(list, (x) => x.id === 'b' || x.id === 'd');
    expect(kept).toEqual([r('a'), r('c')]);
    expect(putBack(kept, removed)).toEqual(list);
  });

  it('a record added meanwhile stays; a record already back is not doubled', () => {
    const { kept, removed } = takeOut([r('a'), r('b')], (x) => x.id === 'a');
    expect(putBack([r('new'), ...kept], removed)).toEqual([r('a'), r('new'), r('b')]);
    expect(putBack([r('a'), r('b')], removed)).toEqual([r('a'), r('b')]);
  });

  it('item refs in outfits come back at the same position; deleted outfits are skipped', () => {
    const outfits = [
      { id: 'o1', itemIds: ['x', 'i', 'y'] },
      { id: 'o2', itemIds: ['z'] },
      { id: 'o3', itemIds: ['i'] },
    ];
    const t = takeRefs(outfits, 'i');
    expect(t.owners.map((o) => o.itemIds)).toEqual([['x', 'y'], ['z'], []]);
    const back = putRefs(
      t.owners.filter((o) => o.id !== 'o3'),
      'i',
      t.refs,
    );
    expect(back.map((o) => o.itemIds)).toEqual([['x', 'i', 'y'], ['z']]);
  });
});
