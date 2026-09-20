# Review — Dependency-direction arrows on the plan board

## Acceptance Check (`acceptance.md`)

- [x] **Single dependency / no gate**: Trace from prerequisite card ends in an arrowhead touching the left edge of dependent card pointing at waiting card. (Verified via `tracePath` source-to-target geometry).
- [x] **AND/OR gates & join gates**: Each prerequisite traces into gate box; gate output traces into unblocked card. Series join gates handled correctly.
- [x] **Milestone requirements**: Milestone-to-milestone dashed `.plan-edge.ms` traces carry the same arrowhead.
- [x] **Arrowhead colour match**: Uses `context-stroke` which inherits edge stroke color (default grey, green `#1f9d6b99` on `hot`, accent on `run`, warn-yellow on `crit`).
- [x] **Size parity**: `markerUnits="userSpaceOnUse"` ensures 2.6px critical-path and 2.4px milestone strokes do not render oversized arrowheads compared to 1.6px normal edges.
- [x] **Pan & zoom**: Marker defined inside the scaled/translated SVG `<g>` along with paths, panning and zooming with the board.
- [x] **Direction independent of layout**: Direction comes from edge definition (`tracePath(src, dst)`), remaining correct even if cards are dragged vertically or right-to-left.
- [x] **Existing behaviour untouched**: Vias, gate boxes, milestone boxes, node drag/resize, and critical-path panel function unchanged.
- [x] **E2E tests**: `e2e/app.spec.js` §6 asserts `#plan-arrow` definition and `marker-end` on dependency traces.
- [x] **Tests, lint, build**: `pnpm test`, `pnpm lint`, `pnpm build` all pass successfully (239 unit/component tests passed).

## Over-Engineering Audit

- **Unused flexibility**: None. The implementation uses standard SVG markers (`<marker>`) and CSS (`marker-end`) without speculative configuration options or unused toggles.
- **Reinvented stdlib / platform features**: None. Leveraging native SVG `markerUnits="userSpaceOnUse"` and `fill="context-stroke"` rather than writing custom JS geometry calculations or duplicating DOM nodes per state.
- **Abstractions with one caller**: None. No new wrapper abstractions were introduced.

## Merge Readiness into `main`

- **Diff review (`git diff main...HEAD`)**: Clean, focused changes in `src/app/features/plan.jsx`, `src/app/bridza.css`, `e2e/app.spec.js`, plus pipeline tracking metadata and docs (`spec.md`, `acceptance.md`).
- **Merge test (`git merge-tree`)**: Clean merge with **zero conflicts**.
- **Conclusion**: The merge into `main` will be **clean** and ready immediately.
