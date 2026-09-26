# Spec — #130 Attach files to a ticket from the Kanban

## What
Hover a Kanban card, press **A** → OS file picker opens → chosen files are
stored with that task and shown on the card. Stage runs for that task see the
files.

## Why
Tickets often need a screenshot, log, PDF or design file as context. Today the
only way is to hand-copy files into the task folder. Tagging already has a
one-key hover shortcut (L); attaching should be just as quick.

## Key choice
The idea proposed **F**, but F is already the flow menu (`board.jsx:126`) and L
is tags, not urgency. Use **A** (attach). Hint line on hover becomes
`press L to tag · A to attach [· F for flow]`.

## How
1. **Board (`src/app/features/board.jsx`)** — in the existing hover keydown
   handler, `a`/`A` (not while typing, not on finalized cards) opens a hidden
   `<input type="file" multiple>` for the hovered task. On change, upload
   the files, then refresh the board.
2. **Storage** — files live in `<task>/attachments/<name>` on the task's
   branch, committed like other task-level writes (one commit, message
   `bridza: attach <n> file(s) · <pipeline>/<task>`). Name collisions get a
   `-1`, `-2` suffix; names are slugged with the existing safe-name rule.
   Document the folder in `docs/09-file-format.md`.
3. **Bridge (`server/bridge.js` + store)** — one endpoint accepting
   `{pipeline, task}` + file bodies; writes + commits; returns the stored names.
   Task list projection gains `attachments: string[]`.
4. **Card** — when `attachments.length > 0`, show `📎 <n>` on the card.
5. **Agent context (`server/bridza-run.js`)** — stage prompt gets a short
   `## Attachments` block listing each file's repo-relative path so the agent
   can open it. Omitted when there are none.

## Out of scope
Deleting/renaming attachments, previews, drag-and-drop, attaching from the
task view, size limits.
