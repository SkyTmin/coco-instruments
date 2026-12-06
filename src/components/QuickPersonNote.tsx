import { useMemo, useState } from 'react';
import { Sheet } from '@/components/ui';
import { useFinanceStore } from '@/store';
import { PREFERENCE_TYPES, personInitials } from '@/lib/people';
import { quickPeopleOrder } from '@/lib/people-quick';
import { todayISO } from '@/lib/date';
import { notifySuccess, selectionChanged } from '@/lib/haptics';
import type { PreferenceType } from '@/types';

type Kind = 'detail' | 'preference' | 'conversation';

const KINDS: Array<{ id: Kind; label: string }> = [
  { id: 'detail', label: 'Мелочь' },
  { id: 'preference', label: 'Предпочтение' },
  { id: 'conversation', label: 'Разговор' },
];

/**
 * «О человеке» с главной (v2.177): выбрать человека, одна строка, тип, сохранить.
 * Мелочь → деталь «Другое» в «Что любит»; предпочтение → там же со своим видом;
 * разговор → событие сегодняшним числом.
 */
export function QuickPersonNote({ onClose }: { onClose: () => void }) {
  const people = useFinanceStore((s) => s.people);
  const addPreference = useFinanceStore((s) => s.addPreference);
  const addConversation = useFinanceStore((s) => s.addConversation);
  const [query, setQuery] = useState('');
  const [personId, setPersonId] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<Kind>('detail');
  const [prefType, setPrefType] = useState<PreferenceType>('other');

  const list = useMemo(() => quickPeopleOrder(people, query), [people, query]);
  const person = people.find((p) => p.id === personId);
  const valid = !!person && text.trim().length > 0;

  const save = () => {
    if (!person || !valid) return;
    const value = text.trim();
    if (kind === 'conversation') {
      addConversation({
        personId: person.id,
        date: todayISO(),
        title: value,
        importance: 'normal',
      });
    } else {
      addPreference({
        personId: person.id,
        type: kind === 'detail' ? 'other' : prefType,
        value,
      });
    }
    notifySuccess();
    onClose();
  };

  if (!person) {
    return (
      <Sheet title="О ком запись?" onClose={onClose}>
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Поиск по имени"
          style={{ marginBottom: 10 }}
        />
        {people.length === 0 ? (
          <p className="muted">Пока нет ни одного человека — добавь в разделе «Люди».</p>
        ) : list.length === 0 ? (
          <p className="muted">Никого не нашлось.</p>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            {list.map((p) => (
              <button
                key={p.id}
                className="quick-person"
                onClick={() => {
                  selectionChanged();
                  setPersonId(p.id);
                }}
              >
                <span className="quick-person__avatar">{personInitials(p.name)}</span>
                <span className="quick-person__name">{p.name}</span>
                {p.favorite && <span aria-label="избранное">♥</span>}
              </button>
            ))}
          </div>
        )}
      </Sheet>
    );
  }

  return (
    <Sheet title={`О человеке: ${person.name}`} onClose={onClose}>
      <input
        className="input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
        }}
        placeholder={
          kind === 'conversation'
            ? 'О чём говорили'
            : kind === 'preference'
              ? 'Напр. любит чай с чабрецом'
              : 'Напр. не ест острое'
        }
        enterKeyHint="done"
        autoFocus
      />
      <div className="chips" style={{ marginTop: 10 }}>
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            className={`chip${kind === k.id ? ' is-active' : ''}`}
            onClick={() => {
              selectionChanged();
              setKind(k.id);
            }}
          >
            {k.label}
          </button>
        ))}
      </div>
      {kind === 'preference' && (
        <div className="chips" style={{ marginTop: 8 }}>
          {PREFERENCE_TYPES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`chip${prefType === t.id ? ' is-active' : ''}`}
              onClick={() => {
                selectionChanged();
                setPrefType(t.id);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div className="stack" style={{ marginTop: 14 }}>
        <button className="btn btn--primary btn--block" disabled={!valid} onClick={save}>
          Сохранить
        </button>
        <button className="btn btn--ghost btn--block" onClick={() => setPersonId(null)}>
          Другой человек
        </button>
      </div>
    </Sheet>
  );
}
