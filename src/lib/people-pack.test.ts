import { describe, expect, it } from 'vitest';
import {
  isFullBackup,
  mergePeoplePack,
  peoplePackChanges,
  peoplePackSummary,
  type PeoplePackState,
} from './people-pack';
import type { Person } from '@/types';

const person = (id: string, name: string): Person => ({
  id,
  name,
  category: 'friend',
  closeness: 3,
  tags: [],
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
});

const empty = (): PeoplePackState => ({
  people: [],
  preferences: [],
  gifts: [],
  conversations: [],
  promises: [],
  meetIdeas: [],
  personRelations: [],
  personNoteLinks: [],
  notes: [],
});

const pack = (data: object) => ({ app: 'coco', kind: 'people-pack', version: 1, data });

describe('people-pack: добавить людей из файла', () => {
  it('не файл пакета → null', () => {
    expect(mergePeoplePack(empty(), { app: 'coco', data: {} })).toBeNull();
    expect(mergePeoplePack(empty(), null)).toBeNull();
  });

  it('существующие записи не меняются и не удаляются, даже с тем же id', () => {
    const cur = empty();
    cur.people = [person('a', 'Старое имя')];
    cur.notes = [{ id: 'n1', title: 'Моя заметка', body: 'моё', createdAt: 1, updatedAt: 1 }];
    const res = mergePeoplePack(
      cur,
      pack({
        people: [person('a', 'Новое имя'), person('b', 'Новый')],
        notes: [{ id: 'n1', title: 'Чужая', body: 'чужое' }],
      }),
    )!;
    expect(res.state.people.find((p) => p.id === 'a')!.name).toBe('Старое имя');
    expect(res.state.notes).toHaveLength(1);
    expect(res.state.notes[0].body).toBe('моё');
    expect(res.state.people.map((p) => p.id)).toEqual(['a', 'b']);
    expect(res.added.people).toBe(1);
    expect(res.added.notes).toBe(0);
  });

  it('связи и записи без своего человека отбрасываются', () => {
    const res = mergePeoplePack(
      empty(),
      pack({
        people: [person('x', 'Икс')],
        relations: [{ id: 'r1', fromPersonId: 'x', toPersonId: 'nobody', relationType: 'other' }],
        preferences: [{ id: 'p1', personId: 'nobody', type: 'music', value: 'джаз' }],
        noteLinks: [{ id: 'l1', personId: 'x', noteId: 'missing', createdAt: 1 }],
      }),
    )!;
    expect(res.added).toMatchObject({ people: 1, relations: 0, preferences: 0, noteLinks: 0 });
  });

  it('повторный импорт того же файла ничего не добавляет', () => {
    const file = pack({
      people: [person('x', 'Икс'), person('y', 'Игрек')],
      relations: [{ id: 'r1', fromPersonId: 'x', toPersonId: 'y', relationType: 'relative' }],
      notes: [{ id: 'n', title: 'Заметка', body: '[[Другая]]' }],
      noteLinks: [{ id: 'l', personId: 'x', noteId: 'n', createdAt: 1 }],
    });
    const first = mergePeoplePack(empty(), file)!;
    expect(first.total).toBe(5);
    const second = mergePeoplePack(first.state, file)!;
    expect(second.total).toBe(0);
    expect(second.state.people).toBe(first.state.people);
  });

  it('сводка для окна подтверждения', () => {
    expect(
      peoplePackSummary({
        people: 2,
        notes: 1,
        conversations: 0,
        preferences: 0,
        promises: 0,
        gifts: 0,
        meetIdeas: 0,
        relations: 3,
        noteLinks: 1,
      }),
    ).toBe('людей: 2, заметок: 1, связей: 3');
  });
});

describe('v2.172.1: full restore never takes a people pack', () => {
  it('a people pack is not a full backup, a real export is', () => {
    expect(
      isFullBackup({ app: 'coco', kind: 'people-pack', version: 1, data: { people: [] } }),
    ).toBe(false);
    expect(isFullBackup({ app: 'coco', version: 1, exportedAt: 1, data: { expenses: [] } })).toBe(
      true,
    );
    expect(isFullBackup({ app: 'other', data: {} })).toBe(false);
    expect(isFullBackup(null)).toBe(false);
  });
});

describe('people-pack v2.175: изменения существующих записей', () => {
  const gift = (status: 'idea' | 'bought' | 'given', extra: object = {}) => ({
    id: 'g1',
    personId: 'p1',
    title: 'Книга',
    status,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
  const state = (): PeoplePackState => ({
    ...empty(),
    people: [person('p1', 'Хатижа')],
    gifts: [gift('bought', { note: 'моя заметка' })],
  });

  it('находит изменение: статус подарка «Куплено» → «Подарено»', () => {
    const changes = peoplePackChanges(state(), pack({ gifts: [gift('given')] }));
    expect(changes).toEqual([
      {
        key: 'gifts:g1',
        collection: 'gifts',
        id: 'g1',
        label: 'Подарок «Книга» · Хатижа',
        fields: [{ field: 'status', label: 'Статус', from: 'Куплено', to: 'Подарено' }],
      },
    ]);
  });

  it('по умолчанию изменения не применяются', () => {
    const res = mergePeoplePack(state(), pack({ gifts: [gift('given')] }))!;
    expect(res.total).toBe(0);
    expect(res.state.gifts[0].status).toBe('bought');
  });

  it('отмеченное применяется; поля, которых нет в файле, не стираются', () => {
    const res = mergePeoplePack(state(), pack({ gifts: [gift('given')] }), new Set(['gifts:g1']))!;
    expect(res.updated).toBe(1);
    expect(res.total).toBe(1);
    expect(res.state.gifts[0]).toMatchObject({
      status: 'given',
      note: 'моя заметка',
      createdAt: 1,
    });
    expect(res.state.gifts[0].updatedAt).toBeGreaterThan(1);
  });

  it('only ticked changes; new people are still added; nothing is deleted', () => {
    const cur = { ...state(), people: [person('p1', 'Хатижа'), person('p2', 'Марат')] };
    const file = pack({
      people: [person('p1', 'Хатижа Р.'), person('p2', 'Марат Т.'), person('p3', 'Новый')],
    });
    const changes = peoplePackChanges(cur, file);
    expect(changes.map((c) => c.key)).toEqual(['people:p1', 'people:p2']);
    const res = mergePeoplePack(cur, file, new Set(['people:p2']))!;
    expect(res.state.people.map((p) => p.name)).toEqual(['Хатижа', 'Марат Т.', 'Новый']);
    expect(res.state.gifts).toHaveLength(1);
    expect(res.added.people).toBe(1);
    expect(res.updated).toBe(1);
  });

  it('файл без отличий — изменений нет, как раньше', () => {
    expect(peoplePackChanges(state(), pack({ gifts: [gift('bought')] }))).toEqual([]);
    // Different updatedAt alone is not a change.
    expect(
      peoplePackChanges(state(), pack({ gifts: [gift('bought', { updatedAt: 99 })] })),
    ).toEqual([]);
  });

  it('изменение, которое сломало бы запись (пустое имя), не применяется', () => {
    const res = mergePeoplePack(
      state(),
      pack({ people: [person('p1', '')] }),
      new Set(['people:p1']),
    )!;
    expect(res.state.people[0].name).toBe('Хатижа');
    expect(res.updated).toBe(0);
  });
});
