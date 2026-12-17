import type {
  Obligation,
  PeopleReminderPrefs,
  Person,
  PersonPromise,
  RecurringPayment,
  ReminderPrefs,
} from '@/types';
import { collectPayments } from '@/lib/finance-calc';
import { addDays, parseISO, toISO, todayISO } from '@/lib/date';
import { pluralizeRu } from '@/lib/format';
import { nextBirthday, nextPersonDate, personDateTitle, personDates } from '@/lib/people';

export interface ReminderItem {
  key: string;
  name: string;
  amount: number;
  dueDate: string;
  fireAt: number; // absolute ms, computed in the device's local/Moscow time
  /** Ready message text (people reminders); the server sends it as is. */
  msg?: string;
}

export const DEFAULT_PEOPLE_REMINDERS: PeopleReminderPrefs = { enabled: true, leads: [7, 1, 0] };

/** People reminder settings with defaults (older saves have none). */
export function peopleReminderPrefs(prefs: ReminderPrefs): PeopleReminderPrefs {
  const p = prefs.people;
  if (!p) return DEFAULT_PEOPLE_REMINDERS;
  return {
    enabled: p.enabled !== false,
    leads: Array.isArray(p.leads) ? p.leads.filter((n) => Number.isFinite(n) && n >= 0) : [0],
  };
}

const DAY = 86400000;

/** Moscow is UTC+3 all year (no daylight saving since 2014). */
const MSK_OFFSET_MS = 3 * 3600000;

/** Start of today in Moscow, as a timestamp. */
function todayStartMs(now = Date.now()): number {
  return Math.floor((now + MSK_OFFSET_MS) / DAY) * DAY - MSK_OFFSET_MS;
}

/** Parse "HH:MM" → {h,m}, falling back to the global prefs time. */
function parseTime(t: string | undefined, prefs: ReminderPrefs): { h: number; m: number } {
  if (t && /^\d{1,2}:\d{2}/.test(t)) {
    const [h, m] = t.split(':').map(Number);
    return { h: h || 0, m: m || 0 };
  }
  return { h: prefs.hour, m: prefs.minute };
}

/**
 * Fire time for a due date and a lead, at hour:minute MOSCOW time (the settings say «МСК»), as a
 * timestamp. Built from the date's numbers, so the phone's own time zone does not matter — on a
 * phone set to another zone «09:00 МСК» used to fire at 09:00 local.
 */
export function fireAtFor(dueISO: string, lead: number, h: number, m: number): number {
  const d = parseISO(dueISO);
  if (!d) return 0;
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() - lead, h, m) - MSK_OFFSET_MS;
}

/**
 * Build absolute-timestamp reminders for the server: one per upcoming
 * occurrence × chosen lead-day. Per-item leads/time override the global prefs.
 */
export function buildReminders(
  expenses: Obligation[],
  recurring: RecurringPayment[],
  prefs: ReminderPrefs,
): ReminderItem[] {
  if (!prefs.enabled) return [];

  const cfg = new Map<string, { leads: number[]; time?: string }>();
  for (const o of expenses) {
    if (o.notify === false || o.status === 'closed') continue;
    cfg.set(o.id, { leads: o.notifyLeads ?? [], time: o.notifyTime });
  }
  for (const r of recurring) {
    if (r.notify === false || r.paused) continue;
    cfg.set(r.id, { leads: r.notifyLeads ?? [], time: r.notifyTime });
  }
  if (cfg.size === 0) return [];

  const floor = todayStartMs();
  const horizon = Date.now() + 120 * DAY;
  const from = todayISO();
  const until = toISO(addDays(parseISO(from) ?? new Date(), 120));
  const out: ReminderItem[] = [];

  for (const p of collectPayments(from, until, expenses, recurring)) {
    const c = cfg.get(p.id);
    if (!c) continue;
    const leads = c.leads.length ? c.leads : prefs.leads.length ? prefs.leads : [0];
    const { h, m } = parseTime(c.time, prefs);
    for (const lead of leads) {
      const fireAt = fireAtFor(p.date, lead, h, m);
      if (!fireAt || fireAt < floor || fireAt > horizon) continue;
      out.push({
        key: `${p.kind}:${p.id}:${p.date}:l${lead}`,
        name: p.name,
        amount: p.amount,
        dueDate: p.date,
        fireAt,
      });
    }
  }
  return out.slice(0, 400);
}

const dayMonthFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });

/** "17 февраля" */
function dayMonth(iso: string): string {
  const d = parseISO(iso);
  return d ? dayMonthFmt.format(d) : iso;
}

/** "Сегодня" / "Завтра" / "Через 3 дня" — how far the event is from the reminder day. */
export function whenRu(days: number): string {
  if (days <= 0) return 'Сегодня';
  if (days === 1) return 'Завтра';
  if (days === 2) return 'Послезавтра';
  return `Через ${days} ${pluralizeRu(days, ['день', 'дня', 'дней'])}`;
}

export interface PeopleReminderInput {
  people: Person[];
  promises: PersonPromise[];
}

/**
 * People reminders: birthdays and important dates (each chosen lead), open promises on their
 * `reminderDate`, and open promises without one on their `dueDate`.
 * Sent at the same time of day as payment reminders.
 */
export function buildPeopleReminders(
  input: PeopleReminderInput,
  prefs: ReminderPrefs,
  now = new Date(),
): ReminderItem[] {
  const pp = peopleReminderPrefs(prefs);
  if (!pp.enabled) return [];
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const floor = todayStartMs(now.getTime());
  const horizon = now.getTime() + 120 * DAY;
  const out: ReminderItem[] = [];
  const push = (item: ReminderItem) => {
    if (!item.fireAt || item.fireAt < floor || item.fireAt > horizon) return;
    out.push(item);
  };
  const leads = pp.leads.length ? Array.from(new Set(pp.leads)) : [0];

  for (const person of input.people) {
    const name = person.name.trim() || 'без имени';
    // This year's and next year's birthday — a lead can reach back across New Year.
    const first = nextBirthday(person, today);
    if (!first) continue;
    const dates = [first.date];
    const again = parseISO(first.date);
    if (again) {
      const next = nextBirthday(person, addDays(again, 1));
      if (next) dates.push(next.date);
    }
    for (const date of dates) {
      for (const lead of leads) {
        push({
          key: `bday:${person.id}:${date}:l${lead}`,
          name,
          amount: 0,
          dueDate: date,
          fireAt: fireAtFor(date, lead, prefs.hour, prefs.minute),
          msg: `${whenRu(lead)} день рождения: ${name} (${dayMonth(date)})`,
        });
      }
    }
  }

  // Important dates (v2.176): same leads as birthdays.
  for (const person of input.people) {
    const name = person.name.trim() || 'без имени';
    for (const d of personDates(person)) {
      const first = nextPersonDate(d, today);
      if (!first) continue;
      const occ = [first];
      if (d.yearly) {
        const again = parseISO(first.date);
        const next = again ? nextPersonDate(d, addDays(again, 1)) : null;
        if (next) occ.push(next);
      }
      for (const o of occ) {
        for (const lead of leads) {
          push({
            key: `pdate:${person.id}:${d.id}:${o.date}:l${lead}`,
            name,
            amount: 0,
            dueDate: o.date,
            fireAt: fireAtFor(o.date, lead, prefs.hour, prefs.minute),
            msg: `${whenRu(lead)}: ${personDateTitle(d, o.years)} — ${name} (${dayMonth(o.date)})`,
          });
        }
      }
    }
  }

  const byId = new Map(input.people.map((p) => [p.id, p]));
  for (const promise of input.promises) {
    if (promise.status !== 'open') continue;
    const person = byId.get(promise.personId);
    if (!person) continue;
    const name = person.name.trim() || 'без имени';
    const title = promise.title.trim() || 'обещание';
    if (promise.reminderDate) {
      const due = promise.dueDate ? `, срок ${dayMonth(promise.dueDate)}` : '';
      push({
        key: `prom:${promise.id}:r:${promise.reminderDate}`,
        name,
        amount: 0,
        dueDate: promise.reminderDate,
        fireAt: fireAtFor(promise.reminderDate, 0, prefs.hour, prefs.minute),
        msg: `Обещание для ${name}: ${title}${due}`,
      });
    } else if (promise.dueDate) {
      push({
        key: `prom:${promise.id}:d:${promise.dueDate}`,
        name,
        amount: 0,
        dueDate: promise.dueDate,
        fireAt: fireAtFor(promise.dueDate, 0, prefs.hour, prefs.minute),
        msg: `Сегодня срок обещания для ${name}: ${title}`,
      });
    }
  }
  return out;
}

/** Everything to sync: payments + people, soonest first, within the server cap. */
export function buildAllReminders(
  expenses: Obligation[],
  recurring: RecurringPayment[],
  people: PeopleReminderInput,
  prefs: ReminderPrefs,
): ReminderItem[] {
  return [...buildReminders(expenses, recurring, prefs), ...buildPeopleReminders(people, prefs)]
    .sort((a, b) => a.fireAt - b.fireAt)
    .slice(0, 300);
}

/** Push reminders to the server (no-op in dev — the mocked initData won't validate). */
export async function syncReminders(
  rawInitData: string | undefined,
  prefs: ReminderPrefs,
  expenses: Obligation[],
  recurring: RecurringPayment[],
  people: PeopleReminderInput = { people: [], promises: [] },
): Promise<void> {
  if (!rawInitData || import.meta.env.DEV) return;
  const reminders = buildAllReminders(expenses, recurring, people, prefs);
  try {
    await fetch('/api/reminders/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: rawInitData, reminders }),
    });
  } catch {
    /* offline — will re-sync next time */
  }
}

/** Ask the server to send a test reminder right now. */
export async function testReminder(
  rawInitData: string | undefined,
): Promise<{ ok: boolean; queued?: boolean; dispatched?: boolean; error?: string }> {
  if (!rawInitData) return { ok: false, error: 'no_init_data' };
  try {
    const r = await fetch('/api/reminders/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: rawInitData }),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
