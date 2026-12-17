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
