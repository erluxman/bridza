# Plan board: drop a card onto a milestone box to assign it

## Intent

Slice 2 of #114. Milestone membership is only editable through the side
panel's dropdown, one task at a time, which is why the backlog never shrinks.
Make membership spatial: dragging a task chip and releasing it inside a
milestone box assigns the task to that milestone; releasing it outside every
milestone box (on the canvas, or inside the Backlog box from
`plan-backlog-box` when present) unassigns it. Moving a chip between two
milestone boxes moves membership. The drop target is highlighted while the
pointer is over it.

Membership follows the DROP, not the whole drag path, and the change goes
through the existing `assignMs` → `savePlan` route so the one-milestone-per-
task rule and the plan.json commit stay as they are.

## Acceptance Criteria

- [ ] Drag a chip from the loose band / backlog into milestone A's box → on
      release `plan.milestones[A].tasks` contains the key and the panel
      dropdown shows A.
- [ ] Drag a chip from milestone A's box into B's → A loses it, B gains it
      (still exactly one membership).
- [ ] Drag a chip out of every box → it is unassigned (`— none —`).
- [ ] A drag that starts and ends inside the SAME box only moves the chip
      (position saved) and does not re-save membership.
- [ ] While dragging, the box under the pointer gets a `.drop-target` class
      (visible highlight); the highlight clears on release/cancel.
- [ ] Multi-select drags (selection box) apply the same rule to every dragged
      key at once, in ONE `savePlan` call.
- [ ] Archived cards and the archive/backlog anchors cannot be dropped into a
      milestone (no-op).
- [ ] The milestone box grows to include the dropped chip on the next render
      (existing `boxOf` geometry), no manual re-layout needed.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
