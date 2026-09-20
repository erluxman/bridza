# Dependency-direction arrows on the plan board

## What

Every dependency trace on the plan board ends in an arrowhead at its **target** end, so the picture states which card waits on which. A trace from a prerequisite task points into the AND/OR gate (or straight into the dependent card when there is no gate); the gate's output trace points into the card it unblocks. Milestone → milestone requirement wires get the same arrowhead.

## Why

The board already draws the dependency graph, but the traces are undirected lines. `A —— B` reads equally as "A blocks B" or "B blocks A"; the only way to recover direction today is to notice that layout flows left-to-right, which breaks down as soon as cards are dragged or milestone bands stack. An arrowhead makes the relation unambiguous at a glance without adding a legend or a hover interaction.

## How

- One `<marker id="plan-arrow">` added to the existing `<defs>` in `PlanView`'s SVG (`src/app/features/plan.jsx`, the block that already holds the `plan-dots` pattern). A small triangle, `orient="auto"`, `refX` set so the tip lands on the path's end point rather than overshooting it.
- `markerUnits="userSpaceOnUse"` so the arrowhead is a fixed size. Marker units default to stroke-width, and plan edges run 1.6 (normal), 2.4 (milestone), 2.6 (critical path) — without this the critical-path arrows render noticeably larger than the rest.
- The arrowhead fills with `context-stroke` so a single marker picks up each edge's own colour: default, `.hot` green, `.run` accent, `.crit` warn. No per-state marker duplicates, no JS.
- Applied in `src/app/bridza.css` with one rule — `.plan-edge path { marker-end: url(#plan-arrow); }` — which covers both the task-dependency edges and the `.plan-edge.ms` milestone wires, since both render as a `path` inside a `.plan-edge` group.
- No geometry change. `tracePath(src, dst)` is already authored source → target for every edge pushed in the `gates`/`edges`/`msEdges` build, so `marker-end` is by construction the dependent side. Traces already terminate on the left edge of the gate or card, so the arrow abuts the target without covering its label.
- The markers live inside the pan/zoom `<g transform=…>` along with the paths, so they pan and scale with the board.

Out of scope: the pipeline-timeline strip (its `A → B` chips already show direction as text), any change to trace routing or layout, hover/selection affordances on edges, a legend, and arrowheads on anything that is not a dependency trace.
