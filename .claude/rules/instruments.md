---
paths:
  - 'src/lib/{finance-calc,date,income,reminders}.ts'
  - 'src/pages/finance/**'
  - 'src/pages/{NotesPage,ChatNotePage,NoteListDetailPage,NoteListsPage}.tsx'
  - 'src/pages/clothing/**'
---

## Review fixes (v2.179+) — finance, notes, wardrobe

- **Recurring dates count from the start (v2.179)** — `nthOccurrence(start, k)` in
  `finance-calc.ts`: occurrence k = start + k·interval (months clamp to the month's last day), not
  previous + interval. A «31st» subscription went 31.01 → 28.02 → 28.03 → … forever. Used by
  `nextDueFrom`, `computeRecurring`, `recurringOccurrences` (calendar, reminders, income).
  Nothing is stored — only the computed view changed. Tests «v2.179: …» in `finance-calc.test.ts`.
- **First credit payment not before the start (v2.180)** — `paymentDueDate`: if the payment day
  in the start month is before the start date, the whole schedule shifts one month (taken 20.01,
  paid on the 5th → first 05.02). The form preview shows «Первый платёж». Existing credits with
  such a start move their schedule (and the last payment) a month later — that is the fix.
- **Early payments cover installments (v2.181)** — `collectPayments` (calendar, reminders,
  home «Сегодня», forecast) walks the schedule with `paidSoFar` (real payments, any date):
  installment k shows `min(amount, cumulativeScheduled_k − paid)`, skipped below 0.5 ₽.
  `computeObligation.nextPaymentDate` skips covered installments too. Tests «v2.181: …».
- **Reminder time is Moscow time (v2.182)** — `fireAtFor` in `reminders.ts` builds the timestamp
  from the date's numbers as UTC+3 (`MSK_OFFSET_MS`, Moscow has no DST), and the «today» floor is
  the Moscow day. The UI says «МСК»; before, a phone in another zone fired at local time. Keys
  unchanged (the server's `sent` by key still dedupes). Test «v2.182» passes under any `TZ`.
- **Save waits for the photo upload (v2.183)** — `PhotoPicker` reports `onBusy`; wardrobe item,
  outfit, wish and person forms keep the save button off («Фото загружается…») and `submit`
  returns early while it uploads (pressing save mid-upload stored the record without the photo).
  Test `photo-busy.test.ts` (jsdom, react-dom root; an effect must not return the callback's
  value — React calls it as cleanup).
- **Note list delete has undo (v2.184)** — `removeNoteList` returns undo (list back at its index;
  notes it detached rejoin it unless moved meanwhile; with `deleteNotes` the notes and their
  person links come back). The UI only ever deletes with `deleteNotes = false` (notes are kept,
  «без списка») — the review's «deletes notes without undo» was about the unused branch.
  `NoteListsPage` keeps its confirm and shows «Список удалён · Отменить». Tests in `undo-store.test.ts`.
- **Inspiration photo delete has undo (v2.185)** — `removeInspiration` returns undo; the lightbox
  trash shows «Фото удалено · Отменить». The uploaded file is not deleted on remove (only camera
  shots/sketches call `deleteAttachmentFile`), so undo brings back a working photo.
- **Note title saves as you type (v2.186)** — `ChatNotePage`: 0.7 s after the last keystroke and
  on unmount (`flushTitle`, reads the store, skips deleted/empty/unchanged), besides `onBlur`.
  Chromium blurs a removed input, so «Назад» already saved there; the gap was closing the Mini
  App mid-typing (no blur, no unmount) and WebKit. Checked with Playwright (hash change).
- **Amounts with spaces (v2.187)** — `parseAmount` in `lib/format.ts` (any space kind, «₽/руб»
  suffix, comma decimal) replaces the seven copies of `num()` in finance pages, the wish price and
  the gift price (`Number('1 500')` was NaN). Test `format.test.ts`.
- **Вахта/смены by the calendar; nothing before the start (v2.188)** — `incomeOccurrences` for
  vahta/shift WITHOUT the salary constructor uses `cyclePayouts`: month M earns estimate ×
  `cycleWorkedDays(M)` ÷ average worked days (cycle anchored at `startDate`, no days before it);
  advance of M on `advanceDay` of M, the rest on `salaryDay` of M+1. `monthlyIncome` stays the
  average. All salary/vahta/shift payouts before `startDate` are dropped (callers only look
  forward). Form label for vahta/shift start: «Первый день вахты / Первая смена». Tests «v2.188».
- **Bigger hit areas (v2.189)** — `.compose-piece__del`, `.sticker__del`, `.sticker__handle`,
  `.notes-search__clear`, `.people-pref button` keep their 26–28 px look; a transparent
  `::before` (inset −8…−12 px) makes the tap target ~44 px. Checked with `elementFromPoint`
  ±18 px around the search clear button.
- **parseISO is strict (v2.190)** — a day that does not exist («2026-02-31», 29.02 in a common
  year, month 13, day 0) gives `null` instead of rolling into the next month. Browser date
  inputs never produce such strings; they could come from imported files. Callers already treat
  `null` as «no date». Test `date.test.ts`.
- **Focused field stays above the keyboard (v2.191)** — `lib/keyboard-scroll.ts`
  `installKeyboardScroll()` (App, `NavigationController`): on `focusin` of a field that opens a
  keyboard (`opensKeyboard`: text-like inputs, textarea, contenteditable — not date/time/checkbox),
  for 1.2 s, at 400 ms and on every `visualViewport` resize, if the field is outside the visible
  part (`hiddenByKeyboard`, 12 px margin) → `scrollIntoView({block:'center'})`. Fields that
  follow the keyboard themselves opt out with `data-own-keyboard` (chat composer). Stand: expense
  form, viewport 844 → 420 after focus, field moved from 525 to 186. Not checked on a phone.
