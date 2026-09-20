# Plan board: collapse a milestone box into a single module chip

## Intent

Slice 4 of #114 — the "tasks should not look individual" half. Even fully
categorised, the board shows every chip inside every box, so it still reads
as ~80 cards. Let a milestone box be collapsed into ONE module chip that
shows: title, `done/n`, summed estimate (`~Nh`, when any member has an
estimate), due date, and the gated/done/running colour the box already
computes. Expand/collapse via a caret on the box header and a keyboard
shortcut on the selected milestone. Collapsed state is per-milestone and
persisted (`collapsed: true` on the milestone entry in `plan.json`, accepted
and round-tripped by `savePlan`/`readPlan`), so the board opens the way you
left it.

While a milestone is collapsed, dependency traces that enter or leave any of
its members are drawn to/from the module chip instead (deduplicated), and
milestone→milestone `needs` wires attach to the chip. The critical path and
gate enforcement are unchanged — this is purely a rendering fold.

## Acceptance Criteria

- [ ] Header caret toggles collapse; collapsed milestone renders as one chip
      (no member chips, no member gates) with title, done/n, ~h, due.
- [ ] `collapsed` round-trips through `savePlan`/`readPlan` (vitest), defaults
      to `false`, and unknown/non-boolean values are dropped.
- [ ] Edges from an outside task into a collapsed member terminate at the
      chip; edges from a member to an outside task originate at the chip;
      duplicates (two members → same target) are drawn once.
- [ ] Clicking a collapsed chip selects the milestone (existing panel);
      double-click expands it.
- [ ] Expanding restores member positions exactly (positions are not
      rewritten by collapsing).
- [ ] "Collapse all" / "Expand all" buttons in the topbar.
- [ ] ⚡ critical path length/hours and the "blocked" count are identical
      whether milestones are collapsed or expanded.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
