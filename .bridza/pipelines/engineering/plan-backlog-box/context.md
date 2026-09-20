# Plan board: unassigned tasks live in a labelled Backlog box

## Intent

Slice 1 of #114 (`categorize-the-tasks-in-milestones`). Today a task that is
not in any milestone is drawn as a loose chip in a trailing band with no
frame, so the plan board reads as "a few boxes plus a scatter of individual
cards". Draw every unassigned, non-archived task inside ONE box on the canvas
styled like a milestone box but labelled **Backlog · N unassigned**, exactly
the way `on-the-plan-board-archived-cards-should` (#95) boxed the archive.
The board then reads as boxes only: milestones, backlog, archive.

The backlog box is NOT a milestone: it has no deps, no `needs`, is never on the
critical path, never appears in the milestone dropdown, and is not written to
`plan.json.milestones`. Like the archive box it has one draggable anchor
(store it under `plan.backlog = {x, y}`, same shape as `plan.archive`).

## Acceptance Criteria

- [ ] With ≥1 unassigned task the canvas shows a box titled "Backlog · N
      unassigned" containing exactly the tasks with no milestone; with 0 the
      box is absent.
- [ ] Assigning the last loose task to a milestone (panel dropdown) removes the
      box on the next render; unassigning a task puts it back in the box.
- [ ] The box anchor is draggable via the existing drag system (reserved key,
      like `__archive__`) and persists through `savePlan` as `plan.backlog`;
      `readPlan` returns `backlog: null` when unset (round-trip vitest in
      `src/app/__tests__/plan.test.js`, mirroring the archive case).
- [ ] The topbar counter gains "· N unassigned" (only when N > 0); clicking it
      pans/zooms the view to the backlog box.
- [ ] Milestone boxes never overlap the backlog box (reuse the placed-box
      collision shift).
- [ ] The backlog box is excluded from `msBoxes`, `msEdges`, `criticalPath`
      and the "Requires milestones" picker.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
