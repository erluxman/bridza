# Spec — Auto-advance progress badges on board & plan cards

## What
When a task is being auto-advanced (Automate chain), its kanban card and plan
node show a live chip: `⚡ 3/5 · Build`. A one-off manual stage run keeps the
existing `● running` indicator only, with no chip.

## Why
From outside a task, a manual run and an auto-advancing chain look the same.
The board is where the user checks "is anything moving, and where". The chip
answers three questions without opening the task: is it running, is it
auto-advancing, and which stage is it on.

## Current state
- `GET /api/bridza/state` returns `running: listActiveRuns()`. Each entry is
  `{ pipeline, task, stage, tool, startedAt }` (`server/bridza-run.js:478`).
  Nothing in an entry says whether it belongs to a chain.
- `automateTask` (`server/bridza-run.js:984`) knows `index`, `count` and
  `stageName` for every stage, but only sends them in the NDJSON stream to the
  window that started the chain.
- `App.jsx:142` reduces `running` to a `Set` of `pipeline/task`. `Board`
  (`board.jsx:220`) and `PlanView` (`plan.jsx:137`, `:571`) render
  "running" from that Set.

## How
1. **Server: add chain info to the run entry.** `automateTask` passes
   `chain: { index: i + 1, count: stages.length, name: s.stageName || st }`
   into each `runStage` body. `runStage` copies `body.chain` (when it is an
   object) onto `runEntry.chain`. Manual runs never set it, so their entries
   have no `chain`. `listActiveRuns` needs no change because it already spreads
   the entry.
2. **Client: build a lookup.** In `App.jsx`, next to `runningTasks`, build
   `runningChains: Map<"pipeline/task", chain>` from the `running` entries that
   have a `chain`. Pass it to `Board` and `PlanView`. The existing poll
   refreshes it, so no new fetching is needed.
3. **Shared chip.** Add one small `ChainBadge({ chain })` component (in
   `ui.jsx` or next to the board code):
   - It returns `null` unless `chain` is an object with finite `index` and
     `count` numbers.
   - With a non-empty `name` it shows `⚡ {index}/{count} · {name}`.
     Otherwise it shows `⚡ {index}/{count}`.
4. **Board card.** When `runningChains` has the task, render `ChainBadge` in
   place of the `● running` tag. Otherwise, keep today's behaviour.
5. **Plan node.** In the node's sub-line, render the same chip text in place of
   `● running` when the task has a chain. Colours and edges keep using the
   existing `running` state.

## Out of scope
- Showing a chain on tasks that are not running (queued or paused chains).
- Any change to the task-detail view, the Automate flow, or the poll interval.
- Persisting chain state across a server restart.
