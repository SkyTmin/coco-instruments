// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tma.js/sdk-react', () => ({ cloudStorage: { isSupported: () => false } }));
vi.mock('@/components/Toast', () => ({ showToast: () => {} }));

import { useFinanceStore } from '@/store';

describe('отмена удаления в сторе (v2.178)', () => {
  it('человек возвращается со всеми подарками, обещаниями, разговорами и связями', () => {
    const st = useFinanceStore.getState();
    const a = st.addPerson({
      name: 'Хатижа',
      category: 'friend',
      closeness: 4,
      tags: [],
      favorite: false,
    });
    const b = st.addPerson({
      name: 'Марат',
      category: 'friend',
      closeness: 3,
      tags: [],
      favorite: false,
    });
    st.addGift({ personId: a.id, title: 'Книга', status: 'idea' });
    st.addPromise({ personId: a.id, title: 'Позвонить', status: 'open' });
    st.addConversation({ personId: a.id, date: '2026-12-01', title: 'Кофе', importance: 'normal' });
    st.addPreference({ personId: a.id, type: 'food', value: 'Плов' });
    st.addPersonRelation({ fromPersonId: a.id, toPersonId: b.id, relationType: 'friend' });
    const before = JSON.stringify(useFinanceStore.getState());

    const undo = useFinanceStore.getState().removePerson(a.id);
    const gone = useFinanceStore.getState();
    expect(gone.people.map((p) => p.id)).toEqual([b.id]);
    expect(gone.gifts.length + gone.promises.length + gone.conversations.length).toBe(0);
    expect(gone.personRelations).toHaveLength(0);

    undo();
    expect(JSON.stringify(useFinanceStore.getState())).toBe(before);
  });

  it('вещь возвращается в гардероб и в образы', () => {
    const st = useFinanceStore.getState();
    const item = st.addItem({
      name: 'Куртка',
      category: 'outerwear',
      photos: [],
      tags: [],
    } as never);
    const outfit = st.addOutfit({ name: 'Осень', itemIds: [item.id] } as never);
    const undo = useFinanceStore.getState().removeItem(item.id);
    expect(useFinanceStore.getState().outfits.find((o) => o.id === outfit.id)!.itemIds).toEqual([]);
    undo();
    const s = useFinanceStore.getState();
    expect(s.wardrobe.some((w) => w.id === item.id)).toBe(true);
    expect(s.outfits.find((o) => o.id === outfit.id)!.itemIds).toEqual([item.id]);
  });

  it('v2.184: список заметок возвращается, заметки снова в нём', () => {
    const st = useFinanceStore.getState();
    const list = st.addNoteList('Работа');
    const a = st.addNote({ title: 'A', body: '', listId: list.id });
    const b = st.addNote({ title: 'B', body: '', listId: list.id });
    const before = JSON.stringify({
      lists: useFinanceStore.getState().noteLists,
      notes: useFinanceStore.getState().notes,
    });

    const undo = useFinanceStore.getState().removeNoteList(list.id, false);
    const gone = useFinanceStore.getState();
    expect(gone.noteLists.some((l) => l.id === list.id)).toBe(false);
    expect(gone.notes.filter((n) => n.id === a.id || n.id === b.id).every((n) => !n.listId)).toBe(
      true,
    );

    undo();
    const back = useFinanceStore.getState();
    expect(JSON.stringify({ lists: back.noteLists, notes: back.notes })).toBe(before);
  });

  it('v2.184: список вместе с заметками — тоже возвращается', () => {
    const st = useFinanceStore.getState();
    const list = st.addNoteList('Черновики');
    const a = st.addNote({ title: 'C', body: '', listId: list.id });
    const undo = useFinanceStore.getState().removeNoteList(list.id, true);
    expect(useFinanceStore.getState().notes.some((n) => n.id === a.id)).toBe(false);
    undo();
    expect(useFinanceStore.getState().notes.find((n) => n.id === a.id)?.listId).toBe(list.id);
  });

  it('v2.185: фото вдохновения возвращается на своё место', () => {
    const st = useFinanceStore.getState();
    st.addInspiration([
      { id: 'p1', name: '1.jpg', type: 'image/jpeg', size: 1, url: '/uploads/1.jpg' },
      { id: 'p2', name: '2.jpg', type: 'image/jpeg', size: 1, url: '/uploads/2.jpg' },
    ] as never);
    const before = JSON.stringify(useFinanceStore.getState().inspiration);
    const target = useFinanceStore.getState().inspiration[1];
    const undo = useFinanceStore.getState().removeInspiration(target.id);
    expect(useFinanceStore.getState().inspiration.some((i) => i.id === target.id)).toBe(false);
    undo();
    expect(JSON.stringify(useFinanceStore.getState().inspiration)).toBe(before);
  });
});
