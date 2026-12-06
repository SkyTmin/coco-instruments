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
});
