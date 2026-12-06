import { useEffect, useState } from 'react';
import { tapLight } from '@/lib/haptics';

// «Удалено · Отменить» (v2.178): плашка внизу на 6 секунд после удаления.
// Одна за раз: новое удаление заменяет старую плашку (старое остаётся удалённым).

interface UndoMessage {
  id: number;
  text: string;
  undo: () => void;
}

const UNDO_MS = 6000;
let nextId = 1;
let listener: ((m: UndoMessage | null) => void) | null = null;

export function showUndo(undo: () => void, text = 'Удалено'): void {
  listener?.({ id: nextId++, text, undo });
}

export function UndoHost() {
  const [msg, setMsg] = useState<UndoMessage | null>(null);

  useEffect(() => {
    listener = setMsg;
    return () => {
      listener = null;
    };
  }, []);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [msg]);

  if (!msg) return null;
  return (
    <div className="undo-bar" role="status" key={msg.id}>
      <span className="undo-bar__text">{msg.text}</span>
      <button
        className="undo-bar__btn"
        onClick={() => {
          tapLight();
          msg.undo();
          setMsg(null);
        }}
      >
        Отменить
      </button>
    </div>
  );
}
