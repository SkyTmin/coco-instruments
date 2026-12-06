import { describe, expect, it } from 'vitest';
import type { Person } from '@/types';
import { quickPeopleOrder } from './people-quick';

const p = (id: string, name: string, favorite = false, updatedAt = 0): Person => ({
  id,
  name,
  category: 'friend',
  closeness: 3,
  tags: [],
  favorite,
  createdAt: 0,
  updatedAt,
});

describe('быстрая запись о человеке (v2.177)', () => {
  it('избранные первыми, потом недавние', () => {
    const list = [p('a', 'Аня', false, 5), p('b', 'Борис', true, 1), p('c', 'Вика', false, 9)];
    expect(quickPeopleOrder(list, '').map((x) => x.id)).toEqual(['b', 'c', 'a']);
  });
  it('поиск по части имени, без регистра и «ё»', () => {
    const list = [p('a', 'Алёна'), p('b', 'Борис')];
    expect(quickPeopleOrder(list, 'лен').map((x) => x.id)).toEqual(['a']);
    expect(quickPeopleOrder(list, 'БОР').map((x) => x.id)).toEqual(['b']);
  });
});
