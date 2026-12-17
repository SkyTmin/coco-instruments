import { describe, expect, it } from 'vitest';
import type { Obligation, Person, PersonPromise, RecurringPayment, ReminderPrefs } from '@/types';
import { buildAllReminders, buildPeopleReminders, buildReminders, fireAtFor } from './reminders';
import { todayISO } from './date';

const prefs: ReminderPrefs = { enabled: true, leads: [0], hour: 9, minute: 0 };

function rec(p: Partial<RecurringPayment> = {}): RecurringPayment {
  return {
    id: 'r1',
    name: 'Подписка',
    amount: 299,
    intervalCount: 1,
    intervalUnit: 'month',
    startDate: todayISO(),
    createdAt: 0,
    updatedAt: 0,
    ...p,
  };
}

/** Wall-clock Moscow time of a timestamp, read through the UTC getters. */
const msk = (t: number) => new Date(t + 3 * 3600000);

describe('buildReminders', () => {
  it('returns nothing when globally disabled', () => {
    expect(buildReminders([], [rec()], { ...prefs, enabled: false })).toEqual([]);
  });

  it('builds an auto reminder (lead 0) for an upcoming recurring charge', () => {
    const out = buildReminders([], [rec()], prefs);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out.every((r) => r.key.endsWith(':l0'))).toBe(true);
    expect(out[0].name).toBe('Подписка');
    expect(typeof out[0].fireAt).toBe('number');
  });

  it('honors multiple lead-days (per item)', () => {
    const out = buildReminders([], [rec({ notifyLeads: [0, 1] })], prefs);
    expect(out.some((r) => r.key.endsWith(':l1'))).toBe(true);
    expect(out.some((r) => r.key.endsWith(':l0'))).toBe(true);
  });

  it('uses a per-item custom time', () => {
    const out = buildReminders([], [rec({ notifyLeads: [0], notifyTime: '20:30' })], prefs);
    const d = msk(out[0].fireAt);
    expect(d.getUTCHours()).toBe(20);
    expect(d.getUTCMinutes()).toBe(30);
  });

  it('excludes items with notify === false', () => {
    expect(buildReminders([], [rec({ notify: false })], prefs)).toEqual([]);
  });

  it('an obligation also produces reminders', () => {
    const o: Obligation = {
      id: 'o1',
      name: 'Кредит',
      type: 'credit',
      principalAmount: 100000,
      monthlyPayment: 5000,
      paymentDay: 15,
      termMonths: 12,
      startDate: todayISO(),
      status: 'active',
      payments: [],
      createdAt: 0,
      updatedAt: 0,
    };
    expect(buildReminders([o], [], prefs).length).toBeGreaterThanOrEqual(1);
  });
});

describe('buildPeopleReminders (v2.174)', () => {
  const now = new Date(2026, 1, 10, 8, 0); // 10 февраля 2026, 08:00
  const person = (p: Partial<Person> = {}): Person => ({
    id: 'p1',
    name: 'Хатижа',
    category: 'friend',
    closeness: 4,
    birthday: '1990-02-17',
    tags: [],
    favorite: false,
    createdAt: 0,
    updatedAt: 0,
    ...p,
  });
  const promise = (p: Partial<PersonPromise> = {}): PersonPromise => ({
    id: 'pr1',
    personId: 'p1',
    title: 'Вернуть книгу',
    status: 'open',
    createdAt: 0,
    updatedAt: 0,
    ...p,
  });

  it('old prefs without `people` → birthdays on by default: 7, 1, 0 days before', () => {
    const out = buildPeopleReminders({ people: [person()], promises: [] }, prefs, now);
    const thisYear = out.filter((r) => r.dueDate === '2026-02-17');
    expect(thisYear.map((r) => r.msg)).toEqual([
      'Через 7 дней день рождения: Хатижа (17 февраля)',
      'Завтра день рождения: Хатижа (17 февраля)',
      'Сегодня день рождения: Хатижа (17 февраля)',
    ]);
    // Same time as payment reminders.
    expect(msk(thisYear[2].fireAt).getUTCHours()).toBe(9);
    expect(msk(thisYear[0].fireAt).getUTCDate()).toBe(10);
  });

  it('text for 3 days, own leads, and the off switch', () => {
    const p3 = { ...prefs, people: { enabled: true, leads: [3] } };
    const out = buildPeopleReminders({ people: [person()], promises: [] }, p3, now);
    expect(out[0].msg).toBe('Через 3 дня день рождения: Хатижа (17 февраля)');
    const off = { ...prefs, people: { enabled: false, leads: [3] } };
    expect(buildPeopleReminders({ people: [person()], promises: [] }, off, now)).toEqual([]);
  });

  it('a lead that falls before today is skipped; next year is beyond the horizon', () => {
    const out = buildPeopleReminders(
      { people: [person({ birthday: '1990-02-12' })], promises: [] },
      prefs,
      now,
    );
    expect(out.map((r) => r.key)).toEqual(['bday:p1:2026-02-12:l1', 'bday:p1:2026-02-12:l0']);
  });

  it('a birthday early in January is reminded across New Year', () => {
    const dec = new Date(2026, 11, 28, 8, 0);
    const out = buildPeopleReminders(
      { people: [person({ birthday: '1990-01-02' })], promises: [] },
      prefs,
      dec,
    );
    expect(out.map((r) => r.key)).toEqual(['bday:p1:2027-01-02:l1', 'bday:p1:2027-01-02:l0']);
  });

  it('promise: on reminderDate; without it — on dueDate; closed ones never', () => {
    const out = buildPeopleReminders(
      {
        people: [person({ birthday: undefined })],
        promises: [
          promise({ reminderDate: '2026-02-14', dueDate: '2026-02-20' }),
          promise({ id: 'pr2', title: 'Позвонить', dueDate: '2026-02-11' }),
          promise({ id: 'pr3', dueDate: '2026-02-11', status: 'done' }),
          promise({ id: 'pr4', reminderDate: '2026-02-01' }),
        ],
      },
      prefs,
      now,
    );
    expect(out.map((r) => [r.key, r.msg])).toEqual([
      ['prom:pr1:r:2026-02-14', 'Обещание для Хатижа: Вернуть книгу, срок 20 февраля'],
      ['prom:pr2:d:2026-02-11', 'Сегодня срок обещания для Хатижа: Позвонить'],
    ]);
  });

  it('payments and people together, soonest first, capped at 300', () => {
    const many = Array.from({ length: 400 }, (_, i) =>
      person({ id: `p${i}`, birthday: '1990-03-01' }),
    );
    const out = buildAllReminders([], [], { people: many, promises: [] }, prefs);
    expect(out.length).toBe(300);
    expect(out.every((r, i) => i === 0 || out[i - 1].fireAt <= r.fireAt)).toBe(true);
  });
});

describe('v2.182: reminder time is Moscow time whatever the phone zone', () => {
  it('fireAtFor gives 09:00 MSK = 06:00 UTC, lead days back', () => {
    expect(new Date(fireAtFor('2026-03-10', 0, 9, 0)).toISOString()).toBe(
      '2026-03-10T06:00:00.000Z',
    );
    expect(new Date(fireAtFor('2026-03-10', 2, 0, 30)).toISOString()).toBe(
      '2026-03-07T21:30:00.000Z',
    );
    expect(new Date(fireAtFor('2026-01-01', 1, 23, 59)).toISOString()).toBe(
      '2025-12-31T20:59:00.000Z',
    );
  });
});
