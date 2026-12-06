import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatedNumber, EmptyState, Screen, Sheet, Skeleton, StatTile } from '@/components/ui';
import { IconBell, IconHeart, IconPlus } from '@/components/icons';
import { useFinanceStore } from '@/store';
import { attachmentHref } from '@/lib/images';
import {
  birthdayInDays,
  latestPersonNote,
  nextBirthday,
  personCategories,
  personCategoryEmoji,
  personCategoryLabel,
  peopleStats,
  peopleUpcomingEvents,
  peopleWord,
  personInitials,
} from '@/lib/people';
import { normalizeNoteTitle } from '@/lib/notes-graph';
import { relativeDay } from '@/lib/format';
import { notifySuccess, notifyWarning, selectionChanged, tapLight } from '@/lib/haptics';
import {
  isPeoplePack,
  mergePeoplePack,
  peoplePackChanges,
  peoplePackSummary,
  type PackChange,
} from '@/lib/people-pack';

type PeopleFilter = 'all' | 'close' | 'family' | 'friend' | 'work' | 'favorite' | 'birthday';

const FILTERS: Array<{ id: PeopleFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'close', label: 'Близкие' },
  { id: 'family', label: 'Семья' },
  { id: 'friend', label: 'Друзья' },
  { id: 'work', label: 'Работа' },
  { id: 'favorite', label: 'Избранные' },
  { id: 'birthday', label: 'Дни рождения' },
];

function eventKindLabel(kind: string): string {
  if (kind === 'birthday') return 'День рождения';
  if (kind === 'date') return 'Важная дата';
  if (kind === 'promise') return 'Обещание';
  if (kind === 'gift') return 'Подарок';
  return 'Встреча';
}

export function PeopleDashboardPage() {
  const navigate = useNavigate();
  const people = useFinanceStore((s) => s.people);
  const gifts = useFinanceStore((s) => s.gifts);
  const conversations = useFinanceStore((s) => s.conversations);
  const promises = useFinanceStore((s) => s.promises);
  const meetIdeas = useFinanceStore((s) => s.meetIdeas);
  const hydrated = useFinanceStore((s) => s.hydrated);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PeopleFilter>('all');
  const mergePack = useFinanceStore((s) => s.mergePeoplePack);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pack, setPack] = useState<{
    payload: unknown;
    summary: string;
    changes: PackChange[];
  } | null>(null);
  // Changes to existing records the user ticked (off by default).
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [packMsg, setPackMsg] = useState('');

  const readPack = async (file: File) => {
    setPackMsg('');
    try {
      const payload: unknown = JSON.parse(await file.text());
      if (!isPeoplePack(payload)) {
        setPackMsg('Это не файл «Люди» для Coco.');
        notifyWarning();
        return;
      }
      const s = useFinanceStore.getState();
      const current = {
        people: s.people,
        preferences: s.preferences,
        gifts: s.gifts,
        conversations: s.conversations,
        promises: s.promises,
        meetIdeas: s.meetIdeas,
        personRelations: s.personRelations,
        personNoteLinks: s.personNoteLinks,
        notes: s.notes,
      };
      const preview = mergePeoplePack(current, payload);
      const changes = peoplePackChanges(current, payload);
      if (!preview?.total && !changes.length) {
        setPackMsg('Всё из этого файла уже есть — ничего нового.');
        return;
      }
      setAccepted(new Set());
      setPack({ payload, summary: preview ? peoplePackSummary(preview.added) : '', changes });
    } catch {
      setPackMsg('Не удалось прочитать файл.');
      notifyWarning();
    }
  };

  const stats = useMemo(() => peopleStats({ people, gifts, promises }), [people, gifts, promises]);
  const upcoming = useMemo(
    () => peopleUpcomingEvents({ people, promises, gifts, meetIdeas, withinDays: 30 }).slice(0, 4),
    [gifts, meetIdeas, people, promises],
  );

  const filteredPeople = useMemo(() => {
    const key = normalizeNoteTitle(query);
    return [...people]
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt)
      .filter((person) => {
        const categories = personCategories(person);
        if (filter === 'close' && person.closeness < 4) return false;
        if (filter === 'family' && !categories.includes('family')) return false;
        if (filter === 'friend' && !categories.includes('friend')) return false;
        if (filter === 'work' && !categories.includes('work')) return false;
        if (filter === 'favorite' && !person.favorite) return false;
        if (filter === 'birthday' && !person.birthday) return false;
        if (!key) return true;
        return normalizeNoteTitle(
          `${person.name} ${person.description ?? ''} ${person.city ?? ''} ${personCategoryLabel(person)} ${person.tags.join(' ')}`,
        ).includes(key);
      });
  }, [filter, people, query]);

  const go = (path: string) => {
    tapLight();
    navigate(path);
  };

  if (!hydrated) {
    return (
      <Screen title="Люди" subtitle="Близкие, даты и важное">
        <div className="stack">
          <Skeleton height={52} radius={16} />
          <Skeleton height={118} radius={20} />
          <Skeleton height={82} radius={18} />
          <Skeleton height={82} radius={18} />
        </div>
      </Screen>
    );
  }

  return (
    <Screen
      title="Люди"
      subtitle="Близкие, даты и важное"
      action={
        <div className="row" style={{ gap: 8 }}>
          <button
            className="icon-round"
            onClick={() => go('/finance/settings')}
            aria-label="Напоминания"
          >
            <IconBell size={20} />
          </button>
          <button
            className="icon-round people-add-round"
            onClick={() => go('/people/new')}
            aria-label="Новый человек"
          >
            <IconPlus size={21} />
          </button>
        </div>
      }
    >
      <div className="stack people-page stagger">
        <button className="people-new-hero" onClick={() => go('/people/new')}>
          <span className="people-new-hero__icon">
            <IconHeart />
          </span>
          <span>
            <b>Новый человек</b>
            <small>Имя, дата, короткая заметка — остальное потом</small>
          </span>
        </button>

        <button className="btn btn--ghost btn--block" onClick={() => fileRef.current?.click()}>
          Добавить из файла
        </button>
        {packMsg && <p className="muted">{packMsg}</p>}
        <input
          ref={fileRef}
          hidden
          type="file"
          accept="application/json,.json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void readPack(f);
            e.target.value = '';
          }}
        />

        <div className="notes-search-wrap">
          <input
            className="input notes-search notes-search--list"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Найти человека, тег или город"
          />
          {query && (
            <button
              className="notes-search__clear"
              onClick={() => setQuery('')}
              aria-label="Очистить"
            >
              ×
            </button>
          )}
        </div>

        <div className="people-filter chips">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              className={`chip${filter === item.id ? ' is-active' : ''}`}
              onClick={() => {
                selectionChanged();
                setFilter(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="card">
          <div className="stat-grid">
            <StatTile label="Людей" value={<AnimatedNumber value={stats.people} />} />
            <StatTile label="Дней рождения" value={<AnimatedNumber value={stats.birthdays} />} />
            <StatTile label="Идей подарков" value={<AnimatedNumber value={stats.giftIdeas} />} />
            <StatTile label="Обещаний" value={<AnimatedNumber value={stats.promises} />} />
          </div>
        </div>

        {upcoming.length > 0 && (
          <div className="card people-soon">
            <div className="people-section-title">Скоро</div>
            <div className="stack">
              {upcoming.map((event, index) => (
                <button
                  key={event.id}
                  className="people-soon__row"
                  onClick={() => go(`/people/${event.personId}`)}
                  style={{ animationDelay: `${Math.min(index, 4) * 40}ms` }}
                >
                  <span>
                    <b>{event.title}</b>
                    <small>
                      {eventKindLabel(event.kind)} · {event.personName}
                    </small>
                  </span>
                  <em>{event.days === 0 ? 'сегодня' : relativeDay(event.date)}</em>
                </button>
              ))}
            </div>
          </div>
        )}

        {filteredPeople.length > 0 ? (
          <div className="stack stagger-skip">
            {filteredPeople.map((person, index) => {
              const birthday = nextBirthday(person);
              return (
                <button
                  key={person.id}
                  className="person-card"
                  onClick={() => go(`/people/${person.id}`)}
                  style={{ animationDelay: `${Math.min(index, 12) * 28}ms` }}
                >
                  <span className="person-card__avatar">
                    {person.avatar ? (
                      <img src={attachmentHref(person.avatar)} alt="" loading="lazy" />
                    ) : (
                      <span>{personInitials(person.name)}</span>
                    )}
                  </span>
                  <span className="person-card__body">
                    <span className="person-card__top">
                      <b>{person.name}</b>
                      {person.favorite && <i>♡</i>}
                    </span>
                    <span className="person-card__meta">
                      {personCategoryEmoji(person)} {personCategoryLabel(person)}
                      {birthday && <> · день рождения {birthdayInDays(birthday.days)}</>}
                    </span>
                    <span className="person-card__note">
                      {latestPersonNote(person, conversations)}
                    </span>
                    {person.tags.length > 0 && (
                      <span className="person-card__tags">
                        {person.tags.slice(0, 4).map((tag) => (
                          <small key={tag}>#{tag}</small>
                        ))}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="card people-empty-card stagger-skip">
            <EmptyState
              icon="♡"
              title={people.length ? 'Ничего не найдено' : 'Пока никого нет'}
              sub={
                people.length
                  ? 'Попробуйте другой фильтр или запрос'
                  : 'Добавьте первого человека, чтобы помнить важное'
              }
            />
            {!people.length && (
              <button className="btn btn--primary btn--block" onClick={() => go('/people/new')}>
                Добавить человека
              </button>
            )}
          </div>
        )}

        {people.length > 0 && (
          <div className="people-footnote">
            <AnimatedNumber value={people.length} /> {peopleWord(people.length)} в личной базе
          </div>
        )}
      </div>

      {pack && (
        <Sheet title="Из файла" onClose={() => setPack(null)}>
          {pack.summary ? (
            <p style={{ marginTop: -4, marginBottom: 12 }}>
              <b>Добавлю:</b> {pack.summary}.
            </p>
          ) : (
            <p className="muted" style={{ marginTop: -4, marginBottom: 12 }}>
              Нового в файле нет.
            </p>
          )}
          {pack.changes.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <p style={{ margin: '0 0 6px' }}>
                <b>Изменю</b> (отметь, что заменить):
              </p>
              <div className="stack" style={{ gap: 6 }}>
                {pack.changes.map((c) => (
                  <label
                    key={c.key}
                    className="card"
                    style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: 12 }}
                  >
                    <input
                      type="checkbox"
                      style={{ width: 22, height: 22, flex: 'none', marginTop: 2 }}
                      checked={accepted.has(c.key)}
                      onChange={(e) => {
                        const next = new Set(accepted);
                        if (e.target.checked) next.add(c.key);
                        else next.delete(c.key);
                        setAccepted(next);
                      }}
                    />
                    <span style={{ minWidth: 0 }}>
                      <b style={{ display: 'block' }}>{c.label}</b>
                      {c.fields.map((f) => (
                        <small key={f.field} className="muted" style={{ display: 'block' }}>
                          {f.label}: {f.from} → {f.to}
                        </small>
                      ))}
                    </span>
                  </label>
                ))}
              </div>
              <button
                className="btn btn--ghost btn--block"
                style={{ marginTop: 8 }}
                onClick={() =>
                  setAccepted(
                    accepted.size === pack.changes.length
                      ? new Set()
                      : new Set(pack.changes.map((c) => c.key)),
                  )
                }
              >
                {accepted.size === pack.changes.length ? 'Снять все' : 'Отметить все'}
              </button>
            </div>
          )}
          <p className="muted" style={{ marginBottom: 16, fontSize: 13 }}>
            Ничего не удаляется. Неотмеченные изменения останутся как было у тебя.
          </p>
          <div className="stack">
            <button
              className="btn btn--primary btn--block"
              disabled={!pack.summary && accepted.size === 0}
              onClick={() => {
                const res = mergePack(pack.payload, accepted);
                setPack(null);
                if (res?.total) {
                  const parts: string[] = [];
                  const added = peoplePackSummary(res.added);
                  if (added) parts.push(`добавлено: ${added}`);
                  if (res.updated) parts.push(`изменено записей: ${res.updated}`);
                  setPackMsg(`Готово — ${parts.join('; ')} ✅`);
                  notifySuccess();
                } else {
                  setPackMsg('Ничего не изменилось.');
                }
              }}
            >
              {pack.summary && accepted.size
                ? 'Добавить и изменить'
                : accepted.size
                  ? 'Изменить'
                  : 'Добавить'}
            </button>
            <button className="btn btn--ghost btn--block" onClick={() => setPack(null)}>
              Отмена
            </button>
          </div>
        </Sheet>
      )}
    </Screen>
  );
}
