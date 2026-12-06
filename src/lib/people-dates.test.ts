import { describe, expect, it } from 'vitest';
import type { Person, PersonDate, ReminderPrefs } from '@/types';
import { nextPersonDate, peopleUpcomingEvents, personDates } from './people';
import { buildPeopleReminders } from './reminders';

const person = (dates?: PersonDate[]): Person => ({
  id: 'p1',
  name: 'Хатижа',
  category: 'friend',
  closeness: 4,
  tags: [],
  favorite: false,
  dates,
  createdAt: 0,
  updatedAt: 0,
});
const d = (p: Partial<PersonDate> = {}): PersonDate => ({
  id: 'd1',
  title: 'День знакомства',
  date: '2020-02-17',
  yearly: true,
  ...p,
});
const prefs: ReminderPrefs = { enabled: true, leads: [0], hour: 9, minute: 0 };

describe('важные даты у человека (v2.176)', () => {
  const from = new Date(2026, 1, 10);

  it('yearly: next occurrence and how many years', () => {
    expect(nextPersonDate(d(), from)).toEqual({ date: '2026-02-17', days: 7, years: 6 });
    expect(nextPersonDate(d({ date: '2020-02-01' }), from)).toEqual({
      date: '2027-02-01',
      days: 356,
      years: 7,
    });
  });

  it('one-time: the date itself, gone once past', () => {
    expect(nextPersonDate(d({ yearly: false, date: '2026-03-01' }), from)?.days).toBe(19);
    expect(nextPersonDate(d({ yearly: false, date: '2026-02-01' }), from)).toBeNull();
  });

  it('old people without dates and broken rows are fine', () => {
    expect(personDates(person())).toEqual([]);
    expect(personDates(person([d({ title: ' ' }), d({ id: 'x', date: 'нет' }), d()]))).toEqual([
      d(),
    ]);
  });

  it('shows in «Скоро»', () => {
    const today = new Date();
    const iso = `2019-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const events = peopleUpcomingEvents({
      people: [person([d({ date: iso })])],
      promises: [],
      gifts: [],
      meetIdeas: [],
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'date', days: 0, personName: 'Хатижа' });
    expect(events[0].title).toMatch(/^День знакомства · \d+ (год|года|лет)$/);
  });

  it('reminders with the birthday leads', () => {
    const out = buildPeopleReminders(
      { people: [person([d()])], promises: [] },
      { ...prefs, people: { enabled: true, leads: [3, 0] } },
      new Date(2026, 1, 10, 8),
    );
    expect(out.map((r) => r.msg)).toEqual([
      'Через 3 дня: День знакомства · 6 лет — Хатижа (17 февраля)',
      'Сегодня: День знакомства · 6 лет — Хатижа (17 февраля)',
    ]);
    const once = buildPeopleReminders(
      {
        people: [person([d({ yearly: false, title: 'Свадьба брата', date: '2026-02-12' })])],
        promises: [],
      },
      { ...prefs, people: { enabled: true, leads: [0] } },
      new Date(2026, 1, 10, 8),
    );
    expect(once.map((r) => r.msg)).toEqual(['Сегодня: Свадьба брата — Хатижа (12 февраля)']);
  });
});
