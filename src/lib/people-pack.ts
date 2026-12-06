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
 * «Пакет людей» — файл, который ДОБАВЛЯЕТ людей и всё, что к ним относится,
 * не трогая то, что уже есть. В отличие от полного импорта (`importAll`),
 * ничего не заменяет и не удаляет: запись с уже существующим id пропускается.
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
  total: number;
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

export function mergePeoplePack(
  current: PeoplePackState,
  payload: unknown,
): PeoplePackMerge | null {
  if (!isPeoplePack(payload)) return null;
  const d = payload.data;
  const now = Date.now();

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
  const total = Object.values(added).reduce((sum, n) => sum + n, 0);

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
