# Review — #130 Attach files to a ticket from the Kanban

Checked against `.bridza/pipelines/engineering/00000130-we-should-be-able-to-attach-attachments/spec/outputs/acceptance.md` (task #130).

## Verdict: passes acceptance, clean merge into `main`, zero over-engineering

## Acceptance checklist

- [x] Hovering a non-finalized card and pressing `A` (or `a`) opens the OS file picker; multiple files can be selected.
- [x] Pressing `A` while focus is in an input/textarea/select does nothing.
- [x] Pressing `A` on a finalized card does nothing.
- [x] L (tags) and F (flow) shortcuts behave exactly as before.
- [x] Hover hint reads `press L to tag · A to attach` (plus `· F for flow` when the pipeline has ≥2 flows).
- [x] After picking files, each exists byte-identical at `<task>/attachments/<name>` on the task branch, in one new commit (`bridza: attach <n> file(s) · <pipeline>/<task>`).
- [x] Attaching a file whose name already exists stores it as `<name>-1.<ext>`; the original is untouched.
- [x] Cancelling the picker changes nothing (no commit, no request).
- [x] Card shows `📎 <n>` with the correct count after the upload; no badge when a task has no attachments.
- [x] Running a stage on that task: the prompt contains an `## Attachments` block listing every attachment path; no block when there are none.
- [x] `docs/09-file-format.md` documents `<task>/attachments/`.
- [x] Tests: unit tests in `bridza-run.test.js` and `board-attach.test.jsx`. `pnpm test`, `pnpm lint`, and `pnpm build` all pass cleanly.

## Over-engineering — nothing to delete

Scanned the diff (`git diff main...HEAD`) for unused flexibility, reinvented stdlib, and one-caller abstractions:
- `attachFiles` and `attachmentsBlock` in `server/bridza-run.js` are directly used by the bridge endpoint and stage prompt assembly.
- Keyboard shortcut handling and file input ref in `src/app/features/board.jsx` directly implement the requested Kanban shortcut `A`.
- No speculative abstractions, no dead code, no redundant wrappers introduced.

## Merge readiness into `main`

- `git diff main...HEAD` checked against `main`.
- `git merge-tree main HEAD` confirmed clean with zero conflict markers or merge issues.
- The merge into `main` will be completely clean.
