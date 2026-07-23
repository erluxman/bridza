# Acceptance — Tasks UI/UX (#4 review-ui-and-ux)

Given/When/Then criteria. Each maps to a design decision in `design.md` and is
demonstrated in `prototype.html`.

## Create

- **A1 — short title, rich description.**
  Given the New Task card, When I type a one-line title and a multiline
  description, Then both are captured separately and the title stays a single
  short line (no run-on paragraphs).
- **A2 — flow auto-pick, overridable.**
  Given I type a title like "Fix login crash", When the card has multiple flows,
  Then it auto-selects the best-fit flow (Bugfix) and shows the stage sequence,
  And I can override the selection.
- **A3 — base branch selection.**
  Given the card, When I open **Base branch**, Then I see `main` (default) plus
  other local branches (merged work), And the task forks from and is PR'd against
  the one I pick.
- **A4 — modal only closes deliberately.**
  Given the card is open, When I click the backdrop or select text in the
  description and release outside the box, Then the card stays open; it closes
  ONLY on **Cancel** or a successful **Create**.

## Persist + view

- **A5 — description persisted.**
  Given I create a task with a description, When it is saved, Then `metadata.json`
  holds `description` and `base`, and `context.md` is seeded `# <title>` + the
  description.
- **A6 — description visible in detail.**
  Given a task with a description, When I open its detail, Then the description is
  shown (not just the title), And the details card shows the flow, branch, and
  **PR base**.

## Hand-off

- **A7 — shareable id.**
  Given any task, Then it has a stable id `#<ref> · <pipeline>/<task>` shown and
  copyable.
- **A8 — paste to agent.**
  Given a task, When I click **⎘ Paste to agent**, Then the clipboard holds a
  self-contained bundle with title, description, type, pipeline, flow, base
  branch, and the ordered stages with their verbatim system prompts + gates, plus
  "Use the bridza skill to solve this ticket"; And a confirmation shows the id.

## Flow + status

- **A9 — stages and gates legible.**
  Given a task's detail, Then each stage shows its name and acceptance **gate**,
  in order, with a status (pending / running / done).
- **A10 — progress + finalize target.**
  Given a task, Then the board card shows progress, And detail states the base
  branch the task finalizes (merges/PRs) into.

## Reviewed

- **A11** — spec.md + acceptance.md exist and the concept is captured — this
  stage's gate ("reviewed") is met when a human signs off on this document.
