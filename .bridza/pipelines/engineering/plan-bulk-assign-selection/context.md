# Plan board: assign a whole selection to a milestone at once

## Intent

Slice 3 of #114. The board already supports rubber-band selection (#63 →
`selectedKeys`), but the only thing you can do with a selection is drag it.
With 40+ loose tasks, categorising them one dropdown at a time is the reason
the board is still a scatter. When ≥2 tasks are selected, show a small
selection panel (same `plan-panel` aside used for a single task) with:

- "Assign N tasks to milestone…" (dropdown of existing milestones + "— none —")
- "＋ New milestone from selection" (creates the milestone, names it
  "Milestone k", assigns all selected, then focuses the milestone panel so the
  user renames it)
- "Set estimate for N tasks" (hours, applied to each selected key)

All three are ONE `savePlan` call each. Escape / clicking empty canvas clears
the selection as it does today.

## Acceptance Criteria

- [ ] Selecting ≥2 tasks opens the selection panel; selecting 1 keeps today's
      single-task panel; 0 closes it.
- [ ] "Assign to milestone" moves every selected key into the chosen
      milestone and out of any other, in a single plan save/commit.
- [ ] "New milestone from selection" creates a milestone with a fresh
      `ms-…` id containing exactly the selected keys, then opens its panel
      with the name field focused.
- [ ] "Set estimate" writes `plan.est[key]` for every selected key (0/empty
      clears them).
- [ ] The selection survives the save (keys stay highlighted) so a second
      action can be applied.
- [ ] Archived cards inside the rubber band are ignored by all three actions.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
