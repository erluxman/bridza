# Acceptance — Dependency-direction arrows on the plan board

- [ ] On a plan with a single dependency and no gate, the trace from the prerequisite card ends in an arrowhead touching the left edge of the dependent card — pointing at the card that is waiting, not at the one it waits on.
- [ ] With an AND or OR gate, each prerequisite's trace ends in an arrowhead on the gate box, and the gate's output trace ends in an arrowhead on the card it unblocks. A task with both an AND and an OR group also arrows into the series join gate and from the join into the card.
- [ ] Milestone → milestone requirement wires (the dashed `.plan-edge.ms` traces) carry the same arrowhead.
- [ ] Arrowhead colour matches its own edge's state: grey by default, green on a satisfied (`hot`) edge, accent on a `run` edge, warn-yellow on a critical-path edge when ⚡ Critical path is on.
- [ ] Arrowheads are the same size on all edges — the thicker critical-path (2.6) and milestone (2.4) strokes do not render larger arrows than a normal 1.6 edge.
- [ ] Arrowheads pan and zoom with the board: after dragging the background and zooming, every arrow is still seated on its target's edge.
- [ ] Dragging a card so its dependency runs right-to-left or vertically keeps the arrow on the dependent end — direction comes from the edge, not from left-to-right layout.
- [ ] Existing plan-board behaviour is untouched: via dots, gate boxes, milestone boxes, node drag/resize, and the critical-path panel all render and behave as before.
- [ ] `e2e/app.spec.js` (§6, plan board) asserts the rendered board defines the arrow marker and that dependency traces carry `marker-end`.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
