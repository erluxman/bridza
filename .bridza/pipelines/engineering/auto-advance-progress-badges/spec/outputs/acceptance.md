# Acceptance — Auto-advance progress badges

## Server payload
- [ ] While `automateTask` runs stage *i* of *n*, that task's entry in
      `GET /api/bridza/state` `running[]` has
      `chain: { index: i+1, count: n, name: <stageName or stage id> }`.
- [ ] A run started with `POST /api/bridza/run` (manual) has no `chain` field.
- [ ] Unit test (`bridza-run.test.js`): `runStage` with `body.chain` puts it on
      the `listActiveRuns()` entry. Without `body.chain`, the entry has no chain.

## Board card
- [ ] Running entry `{ chain: { index: 3, count: 5, name: "Build" } }` → the
      card shows `⚡ 3/5 · Build` and does not show `● running`.
- [ ] Chain with a missing or empty `name` → the card shows `⚡ 3/5`.
- [ ] Manual running entry (no `chain`) → the card shows the existing
      `● running` tag and no `⚡` chip.
- [ ] When the next poll brings a new `index`/`name`, the chip updates without
      a reload.

## Plan node
- [ ] The same chained task shows the same chip text on its plan node.
- [ ] A manual run still shows `● running`, and the node keeps the `running`
      state class.

## Null-safety
- [ ] `ChainBadge` renders nothing and does not throw for `chain` values of
      `null`, `{}`, `{ index: 2 }`, `{ count: 5 }` and `{ index: "x", count: 5 }`.
      In those cases the card falls back to `● running`.

## Regression
- [ ] `vitest` passes, including `board-tags`, `plan`, `ux-views` and
      `task-auto`.
- [ ] `e2e/ux-views.spec.js` passes.
