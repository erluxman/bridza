# Dissect · Categorize the tasks in milestones (#114)

Output is on the plan board (`.bridza/plan.json` + six new sub-task folders), not this note.

## Sub-tasks (all `engineering/`, type subtask, stages spec → build → review)

| id | slice | est |
|---|---|---|
| plan-backlog-box | unassigned tasks render inside one labelled Backlog box (no more loose chips) | 3h |
| plan-drag-into-milestone | drop a card on a milestone box to assign, drop outside to unassign | 5h |
| plan-bulk-assign-selection | rubber-band selection → assign all / new milestone from selection / set est | 3h |
| plan-collapse-milestones | fold a milestone box into one module chip (done/n, ~h, due), persisted | 6h |
| task-milestone-picker-at-birth | pick a milestone in the inbox Promote modal and on the task page | 4h |
| plan-agent-categorize-backlog | agent proposes milestones for the backlog; reviewable, app is sole writer | 8h |

Deps: `plan-agent-categorize-backlog` waits on `plan-backlog-box` (AND). Everything else is independent.
Milestone: `ms-plan-board-milestones` "Plan board: milestones first" — also holds #63, #88, #95, #96, #97, #114 and the cmd+wheel zoom idea.

## Backlog categorised now (the direct ask)

45 loose tasks → 0. New milestones: `ms-git-history-hygiene` (needs ms-git-merge),
`ms-task-session-persistence` (needs ms-agent-reliability), `ms-kanban-sidebar-tags`,
`ms-plan-board-milestones`. Existing milestones extended (git-merge, create-pr,
agent-reliability, auto-advance-transparency, first-launch-delight, numbered-folders).
Existing memberships were not moved.

Overlap to resolve on review: #88 and #96 asked for exactly this categorisation and are
now satisfied by this board; archive or fold them into #114.

## Merge readiness → `main`

Branch touches only `.bridza/` (six new task folders, `plan.json`, this note).
`git merge-tree --write-tree main HEAD` produced a tree with no conflicts; `plan.json` on
`main` is the pre-edit version, so the merge is a clean fast-forward-style apply.
No code changed, so vitest/lint/build are unaffected (deps are not installed in this
worktree, tests were not executed here).
