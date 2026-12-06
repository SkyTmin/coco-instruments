---
paths:
  - "src/lib/storage.ts"
  - "src/lib/sync-merge.ts"
  - "app.js"
---

## Per-key revisions (v2.173) — `app.js` `/api/store/*`, `src/lib/storage.ts`, `src/lib/sync-merge.ts`

Owner asked to stop «last writer wins»: an offline start with an old/empty cache, or Mini App +
website, could overwrite the server.

- **Server**: rev in a sidecar `<key>.rev` next to `<key>.json` (value file format unchanged —
  backups, restore, rollback read it as before). No sidecar = rev 0. `get` returns `revs`; `set`
  takes `baseRev`, mismatch → 409 `{rev, value}`; no `baseRev` (old cached bundle) = old
  behaviour. `remove` bumps the rev. Rev is written before the value.
- **Client** (`ServerStorage`): `localStorage.__coco_sync` = `{revs, dirty}`; in memory
  `baseValues` (last server value, for 3-way merge) and `staleKeys` (value came from the offline
  cache). Writes carry `baseRev`. A stale key or one with an unknown rev is compared with the
  server first (`reconcile`) — never sent blind. 409 → `applyConflict` → `resolveConflict`:
  personal keys (`finance|notes|people|wardrobe|camera|calculator.*`) merge record arrays by id
  (one-side change wins; both — newer `updatedAt`, tie → local; deletions stick unless the other
  side edited; no base → union); opaque keys (games, settings) whole: stale copy → server wins,
  fresh edit → local wins. Then toast «Данные обновились на другом устройстве» and
  `onRemoteChange` → store flushes its debounced writes and re-runs `hydrate()` (`get` returns the
  queued merged value first).
- sendBeacon carries `baseRev` and only for compared keys; `dirty` survives the close, so a
  refused beacon is merged on the next launch.
- Tests: `tests/server.test.js` «revs: …», `src/lib/storage.test.ts` (fake server).
- Known limit: base is in memory only — after a restart a conflict merges without a base (union:
  a record deleted on one device can come back).

## People reminders (v2.174) — `src/lib/reminders.ts` `buildPeopleReminders`, `NotificationSettingsPage`

- `ReminderPrefs.people?: {enabled, leads}` (in `finance.reminders`); missing → on, leads 7/1/0
  (`peopleReminderPrefs`). Same hour:minute as payments. Independent of the payments switch.
- Birthdays: this and next occurrence × leads, within 120 days; promises (open): on
  `reminderDate`, else on `dueDate`. Text built on the device (`msg`), e.g. «Через 3 дня день
  рождения: Хатижа (17 февраля)»; server keeps `msg` and sends `🔔 ` + escaped text.
- `buildAllReminders` = payments + people, soonest first, cap 300 (the server cap).
- Bell on «Люди» opens the same settings page. Tests: `reminders.test.ts`, server «people reminders».

## People import with changes (v2.175) — `src/lib/people-pack.ts`, `PeopleDashboardPage`

- `peoplePackChanges(current, payload)` → existing ids whose fields in the file differ (only
  fields the file has; `id/createdAt/updatedAt` ignored; status shown as «Куплено → Подарено»).
- `mergePeoplePack(current, payload, accept)` applies only ticked keys (`collection:id`) on top
  of the record (file fields over ours, nothing erased, `updatedAt = now`), skips a change that
  would make the record invalid, then adds new ids as before. Default `accept` = none.
- Sheet «Из файла»: «Добавлю: …», «Изменю» with checkboxes (off by default), «Отметить все».

## Important dates (v2.176) — `Person.dates`, `lib/people.ts`, `PersonFormPage`, `PersonDetailPage`

- `Person.dates?: PersonDate[]` `{id, title, date ISO, yearly}` — optional, old saves have none
  (no migration). `personDates` drops rows without title/valid date. `nextPersonDate` → next
  occurrence (`yearly`: this/next year, years count; once: the date, null when past).
- Shown in «Скоро» (`kind: 'date'`, «День знакомства · 6 лет»), in the card («Главное»), and in
  people reminders with the birthday leads: «Через 3 дня: День знакомства · 6 лет — Хатижа (17
  февраля)». Edited in the person form («Важные даты», «+ Добавить дату», «каждый год»).

## Quick person note (v2.177) — `components/QuickPersonNote.tsx`, `lib/people-quick.ts`, HomePage

- First home quick chip «👤 О человеке» (full row; the other four stay in one row). Sheet: pick a
  person (`quickPeopleOrder`: favourites, then recent `updatedAt`, search ignores case/«ё»), one
  line, type: Мелочь → Preference `other`; Предпочтение → Preference with a kind chip (default
  `other`); Разговор → Conversation today, importance normal. Enter saves.

## Undo delete (v2.178) — `lib/undo.ts`, `components/UndoBar.tsx`, store removers

- `removePerson/removeNote/removeExpense/removeRecurring/removeTransaction/removeItem` return an
  undo function. They record what was taken out and where (`takeOut`/`takeRefs`); undo puts it
  back at the old index (`putBack`/`putRefs`), skipping ids already present. Person undo restores
  preferences, gifts, conversations, promises, meet ideas, note links and relations (a relation
  only if the other person still exists); wardrobe item undo restores outfit/collection refs and
  fitting.
- UI calls `showUndo(remover(id), text)` → `UndoHost` (App) shows «… · Отменить» for 6 s; a new
  delete replaces the bar. ChatNotePage's empty-note cleanup is not an explicit delete — only its
  delete button shows undo. Tests: `undo.test.ts`, `undo-store.test.ts`.
