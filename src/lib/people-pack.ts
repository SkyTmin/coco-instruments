import type {
  Conversation,
  Gift,
  MeetIdea,
  Note,
  Person,
  PersonNoteLink,
  PersonPromise,
  PersonRelation,
  Preference,
} from '@/types';

/**
 * «Пакет людей» — файл, который ДОБАВЛЯЕТ людей и всё, что к ним относится.
 * В отличие от полного импорта (`importAll`), ничего не заменяет целиком и не
 * удаляет. Запись с уже существующим id по умолчанию пропускается; если в
 * файле её поля отличаются, это «изменение» (`peoplePackChanges`), и оно
 * применяется, только если пользователь отметил его галочкой (v2.175).
 * Повторный импорт того же файла ничего не меняет.
 */
export interface PeoplePackData {
  people?: Person[];
  preferences?: Preference[];
  gifts?: Gift[];
  conversations?: Conversation[];
  promises?: PersonPromise[];
  meetIdeas?: MeetIdea[];
  relations?: PersonRelation[];
  noteLinks?: PersonNoteLink[];
  notes?: Note[];
}

export interface PeoplePack {
  app: 'coco';
  kind: 'people-pack';
  version: 1;
  data: PeoplePackData;
}

export interface PeoplePackState {
  people: Person[];
  preferences: Preference[];
  gifts: Gift[];
  conversations: Conversation[];
  promises: PersonPromise[];
  meetIdeas: MeetIdea[];
  personRelations: PersonRelation[];
  personNoteLinks: PersonNoteLink[];
  notes: Note[];
}

export interface PeoplePackCounts {
  people: number;
  preferences: number;
  gifts: number;
  conversations: number;
  promises: number;
  meetIdeas: number;
  relations: number;
  noteLinks: number;
  notes: number;
}

export interface PeoplePackMerge {
  state: PeoplePackState;
  added: PeoplePackCounts;
  /** How many existing records were changed (accepted changes only). */
  updated: number;
  total: number;
}

export type PackCollection =
  | 'people'
  | 'preferences'
  | 'gifts'
  | 'conversations'
  | 'promises'
  | 'meetIdeas'
  | 'relations'
  | 'notes';

export interface PackFieldChange {
  field: string;
  label: string;
  from: string;
  to: string;
}

/** One existing record whose fields differ in the file. */
export interface PackChange {
  /** `${collection}:${recordId}` — what the checkbox toggles. */
  key: string;
  collection: PackCollection;
  id: string;
  /** «Подарок «Книга» · Хатижа» */
  label: string;
  fields: PackFieldChange[];
}

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const hasId = (v: unknown): v is { id: string } =>
  !!v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string';
const str = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** A full Coco backup (exportAll). A people pack also says `app: 'coco'`, so
 *  without the `kind` check a pack picked in the full-restore dialog would
 *  replace ALL data with a handful of people. */
export function isFullBackup(payload: unknown): boolean {
  const p = payload as { app?: unknown; kind?: unknown; data?: unknown } | null;
  return (
    !!p &&
    typeof p === 'object' &&
    p.app === 'coco' &&
    p.kind === undefined &&
    !!p.data &&
    typeof p.data === 'object'
  );
}

export function isPeoplePack(payload: unknown): payload is PeoplePack {
  const p = payload as Partial<PeoplePack> | null;
  return (
    !!p &&
    typeof p === 'object' &&
    p.app === 'coco' &&
    p.kind === 'people-pack' &&
    !!p.data &&
    typeof p.data === 'object'
  );
}

/** Append-only: keeps every existing record as is, adds new ids only. */
function addNew<T extends { id: string }>(
  current: T[],
  incoming: unknown[],
  valid: (item: T) => boolean,
): { list: T[]; added: number } {
  const seen = new Set(current.map((item) => item.id));
  const fresh: T[] = [];
  for (const raw of incoming) {
    if (!hasId(raw)) continue;
    const item = raw as T;
    if (seen.has(item.id) || !valid(item)) continue;
    seen.add(item.id);
    fresh.push(item);
  }
  return { list: fresh.length ? [...current, ...fresh] : current, added: fresh.length };
}

// --- Changes to existing records (v2.175) ------------------------------------

/** Fields never compared or overwritten: identity and bookkeeping. */
const SKIP_FIELDS = new Set(['id', 'createdAt', 'updatedAt']);

const FIELD_LABEL: Record<string, string> = {
  name: 'Имя',
  title: 'Название',
  status: 'Статус',
  birthday: 'День рождения',
  phone: 'Телефон',
  socials: 'Соцсети',
  city: 'Город',
  description: 'Кто это',
  tags: 'Теги',
  favorite: 'Избранное',
  category: 'Категория',
  categories: 'Категории',
  closeness: 'Близость',
  value: 'Что',
  type: 'Тип',
  note: 'Заметка',
  date: 'Дата',
  price: 'Цена',
  reaction: 'Реакция',
  dueDate: 'Срок',
  reminderDate: 'Напомнить',
  importance: 'Важность',
  mood: 'Настроение',
  relationType: 'Связь',
  body: 'Текст',
  avatar: 'Фото',
  dates: 'Важные даты',
};

const VALUE_LABEL: Record<string, Record<string, string>> = {
  gifts: { idea: 'Идея', bought: 'Куплено', given: 'Подарено' },
  promises: { open: 'Активно', done: 'Сделано', cancelled: 'Отменено' },
  meetIdeas: { idea: 'Идея', planned: 'Запланировано', done: 'Было' },
};

const COLLECTION_LABEL: Record<PackCollection, string> = {
  people: 'Человек',
  preferences: 'Интерес',
  gifts: 'Подарок',
  conversations: 'Событие',
  promises: 'Обещание',
  meetIdeas: 'План',
  relations: 'Связь',
  notes: 'Заметка',
};

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function show(collection: PackCollection, field: string, v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (field === 'status' && typeof v === 'string') return VALUE_LABEL[collection]?.[v] ?? v;
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
  if (typeof v === 'object') return 'изменено';
  const text = String(v);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** Field-level differences: only fields the file actually has (nothing is erased). */
function diffFields(
  collection: PackCollection,
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
): PackFieldChange[] {
  const out: PackFieldChange[] = [];
  for (const field of Object.keys(incoming)) {
    if (SKIP_FIELDS.has(field)) continue;
    const to = incoming[field];
    if (to === undefined) continue;
    if (same(current[field], to)) continue;
    out.push({
      field,
      label: FIELD_LABEL[field] ?? field,
      from: show(collection, field, current[field]),
      to: show(collection, field, to),
    });
  }
  return out;
}

const PACK_SOURCES: Array<[PackCollection, keyof PeoplePackData, keyof PeoplePackState]> = [
  ['people', 'people', 'people'],
  ['notes', 'notes', 'notes'],
  ['preferences', 'preferences', 'preferences'],
  ['gifts', 'gifts', 'gifts'],
  ['conversations', 'conversations', 'conversations'],
  ['promises', 'promises', 'promises'],
  ['meetIdeas', 'meetIdeas', 'meetIdeas'],
  ['relations', 'relations', 'personRelations'],
];

/**
 * Existing records (same id) whose fields differ in the file — for the
 * preview with checkboxes. Nothing here is applied: `mergePeoplePack` takes
 * the accepted keys.
 */
export function peoplePackChanges(current: PeoplePackState, payload: unknown): PackChange[] {
  if (!isPeoplePack(payload)) return [];
  const d = payload.data;
  const names = new Map(current.people.map((p) => [p.id, p.name]));
  const out: PackChange[] = [];
  for (const [collection, src, dst] of PACK_SOURCES) {
    const have = new Map((current[dst] as Array<{ id: string }>).map((r) => [r.id, r as unknown]));
    const seen = new Set<string>();
    for (const raw of arr<unknown>(d[src])) {
      if (!hasId(raw) || seen.has(raw.id)) continue;
      seen.add(raw.id);
      const cur = have.get(raw.id) as Record<string, unknown> | undefined;
      if (!cur) continue;
      const fields = diffFields(collection, cur, raw as Record<string, unknown>);
      if (!fields.length) continue;
      const rec = cur as { name?: string; title?: string; value?: string; personId?: string };
      const what = rec.name ?? rec.title ?? rec.value ?? '';
      const owner = collection !== 'people' && rec.personId ? names.get(rec.personId) : undefined;
      out.push({
        key: `${collection}:${raw.id}`,
        collection,
        id: raw.id,
        label: `${COLLECTION_LABEL[collection]}${what ? ` «${what}»` : ''}${owner ? ` · ${owner}` : ''}`,
        fields,
      });
    }
  }
  return out;
}

/** Apply accepted changes: the file's fields on top of the record, nothing removed. */
function applyChanges<T extends { id: string }>(
  list: T[],
  incoming: unknown[],
  accept: (id: string) => boolean,
  valid: (item: T) => boolean,
  now: number,
): { list: T[]; updated: number } {
  const byId = new Map<string, Record<string, unknown>>();
  for (const raw of incoming) if (hasId(raw) && !byId.has(raw.id)) byId.set(raw.id, raw as never);
  let updated = 0;
  const next = list.map((item) => {
    const inc = byId.get(item.id);
    if (!inc || !accept(item.id)) return item;
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(inc)) {
      if (SKIP_FIELDS.has(k) || v === undefined) continue;
      if (!same((item as Record<string, unknown>)[k], v)) patch[k] = v;
    }
    if (!Object.keys(patch).length) return item;
    const merged = { ...item, ...patch, updatedAt: now } as T;
    if (!valid(merged)) return item;
    updated += 1;
    return merged;
  });
  return { list: updated ? next : list, updated };
}

export function mergePeoplePack(
  current: PeoplePackState,
  payload: unknown,
  /** Keys from `peoplePackChanges` the user ticked. Default: none — only add. */
  acceptChanges: ReadonlySet<string> = new Set(),
): PeoplePackMerge | null {
  if (!isPeoplePack(payload)) return null;
  const d = payload.data;
  const now = Date.now();

  // Accepted changes first (on the current records), then the usual adding.
  let updated = 0;
  const ok = (collection: PackCollection) => (id: string) =>
    acceptChanges.has(`${collection}:${id}`);
  const change = <T extends { id: string }>(
    collection: PackCollection,
    list: T[],
    incoming: unknown,
    valid: (x: T) => boolean,
  ): T[] => {
    if (!acceptChanges.size) return list;
    const r = applyChanges(list, arr(incoming), ok(collection), valid, now);
    updated += r.updated;
    return r.list;
  };
  const allIds = new Set([
    ...current.people.map((p) => p.id),
    ...arr<unknown>(d.people)
      .filter(hasId)
      .map((p) => p.id),
  ]);
  const ownedAny = (item: { personId?: string }) => !!item.personId && allIds.has(item.personId);
  current = {
    ...current,
    people: change<Person>('people', current.people, d.people, (p) => str(p.name)),
    notes: change<Note>('notes', current.notes, d.notes, (n) => str(n.title)),
    preferences: change<Preference>(
      'preferences',
      current.preferences,
      d.preferences,
      (x) => ownedAny(x) && str(x.value),
    ),
    gifts: change<Gift>('gifts', current.gifts, d.gifts, (x) => ownedAny(x) && str(x.title)),
    conversations: change<Conversation>(
      'conversations',
      current.conversations,
      d.conversations,
      (x) => ownedAny(x) && str(x.title),
    ),
    promises: change<PersonPromise>(
      'promises',
      current.promises,
      d.promises,
      (x) => ownedAny(x) && str(x.title),
    ),
    meetIdeas: change<MeetIdea>(
      'meetIdeas',
      current.meetIdeas,
      d.meetIdeas,
      (x) => ownedAny(x) && str(x.title),
    ),
    personRelations: change<PersonRelation>(
      'relations',
      current.personRelations,
      d.relations,
      (x) => allIds.has(x.fromPersonId) && allIds.has(x.toPersonId),
    ),
  };

  const people = addNew<Person>(
    current.people,
    arr<Person>(d.people).map((p) =>
      hasId(p)
        ? {
            ...p,
            tags: Array.isArray(p.tags) ? p.tags : [],
            favorite: !!p.favorite,
            category: p.category ?? 'other',
            closeness: p.closeness ?? 3,
            createdAt: p.createdAt ?? now,
            updatedAt: p.updatedAt ?? now,
          }
        : p,
    ),
    (p) => str(p.name),
  );
  const personIds = new Set(people.list.map((p) => p.id));
  const owned = (item: { personId?: string }) => !!item.personId && personIds.has(item.personId);

  const notes = addNew<Note>(
    current.notes,
    arr<Note>(d.notes).map((n) =>
      hasId(n)
        ? { ...n, body: n.body ?? '', createdAt: n.createdAt ?? now, updatedAt: n.updatedAt ?? now }
        : n,
    ),
    (n) => str(n.title),
  );
  const noteIds = new Set(notes.list.map((n) => n.id));

  const preferences = addNew<Preference>(
    current.preferences,
    arr(d.preferences),
    (x) => owned(x) && str(x.value),
  );
  const gifts = addNew<Gift>(current.gifts, arr(d.gifts), (x) => owned(x) && str(x.title));
  const conversations = addNew<Conversation>(
    current.conversations,
    arr(d.conversations),
    (x) => owned(x) && str(x.title),
  );
  const promises = addNew<PersonPromise>(
    current.promises,
    arr(d.promises),
    (x) => owned(x) && str(x.title),
  );
  const meetIdeas = addNew<MeetIdea>(
    current.meetIdeas,
    arr(d.meetIdeas),
    (x) => owned(x) && str(x.title),
  );
  const relations = addNew<PersonRelation>(
    current.personRelations,
    arr(d.relations),
    (x) => personIds.has(x.fromPersonId) && personIds.has(x.toPersonId),
  );
  const noteLinks = addNew<PersonNoteLink>(
    current.personNoteLinks,
    arr(d.noteLinks),
    (x) => owned(x) && noteIds.has(x.noteId),
  );

  const added: PeoplePackCounts = {
    people: people.added,
    preferences: preferences.added,
    gifts: gifts.added,
    conversations: conversations.added,
    promises: promises.added,
    meetIdeas: meetIdeas.added,
    relations: relations.added,
    noteLinks: noteLinks.added,
    notes: notes.added,
  };
  const total = Object.values(added).reduce((sum, n) => sum + n, 0) + updated;

  return {
    state: {
      people: people.list,
      preferences: preferences.list,
      gifts: gifts.list,
      conversations: conversations.list,
      promises: promises.list,
      meetIdeas: meetIdeas.list,
      personRelations: relations.list,
      personNoteLinks: noteLinks.list,
      notes: notes.list,
    },
    added,
    updated,
    total,
  };
}

/** «3 человека, 12 записей» — short summary for the confirm sheet / toast. */
export function peoplePackSummary(added: PeoplePackCounts): string {
  const parts: string[] = [];
  if (added.people) parts.push(`людей: ${added.people}`);
  if (added.notes) parts.push(`заметок: ${added.notes}`);
  if (added.conversations) parts.push(`событий: ${added.conversations}`);
  if (added.preferences) parts.push(`интересов: ${added.preferences}`);
  if (added.promises) parts.push(`обещаний: ${added.promises}`);
  if (added.gifts) parts.push(`подарков: ${added.gifts}`);
  if (added.meetIdeas) parts.push(`планов: ${added.meetIdeas}`);
  if (added.relations) parts.push(`связей: ${added.relations}`);
  return parts.join(', ');
}
