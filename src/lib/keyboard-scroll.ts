// Keep the focused field above the on-screen keyboard (v2.191).
//
// In long forms (credit, income) the keyboard could cover the field being typed in: the app
// scrolls inside its own container, and the Telegram webview does not always bring the field
// up by itself. We only act when the field really is hidden — anything the browser already
// shows (or the chat composer, which follows the keyboard itself) is left alone.

const NO_KEYBOARD = new Set([
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'file',
  'hidden',
  'image',
  'month',
  'radio',
  'range',
  'reset',
  'submit',
  'time',
  'week',
]);

/** Does focusing this element open the keyboard? */
export function opensKeyboard(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) return !el.readOnly && !NO_KEYBOARD.has(el.type);
  return el.isContentEditable === true;
}

/** Is the element outside the visible part of the screen (top or bottom, with a margin)? */
export function hiddenByKeyboard(
  rect: { top: number; bottom: number },
  view: { offsetTop: number; height: number },
  margin = 12,
): boolean {
  return rect.bottom > view.offsetTop + view.height - margin || rect.top < view.offsetTop;
}

/** Install once (App). Returns the remover. */
export function installKeyboardScroll(): () => void {
  if (typeof window === 'undefined') return () => {};
  const vv = window.visualViewport;
  let until = 0;
  let timer = 0;

  const check = () => {
    const el = document.activeElement;
    if (!opensKeyboard(el) || Date.now() > until) return;
    if (el.closest('[data-own-keyboard]')) return; // follows the keyboard by itself
    const view = vv
      ? { offsetTop: vv.offsetTop, height: vv.height }
      : { offsetTop: 0, height: window.innerHeight };
    if (hiddenByKeyboard(el.getBoundingClientRect(), view)) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  };

  const onFocus = (e: FocusEvent) => {
    if (!opensKeyboard(e.target as Element)) return;
    until = Date.now() + 1200; // the keyboard slides in for ~0.3–0.6 s
    window.clearTimeout(timer);
    timer = window.setTimeout(check, 400);
  };

  document.addEventListener('focusin', onFocus);
  vv?.addEventListener('resize', check);
  return () => {
    document.removeEventListener('focusin', onFocus);
    vv?.removeEventListener('resize', check);
    window.clearTimeout(timer);
  };
}
