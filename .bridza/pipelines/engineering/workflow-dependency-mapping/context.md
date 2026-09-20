# Workflow dependency and edge mapping

Wire precise task-level ordering dependencies (`all` and `any` gates in `deps`) and hourly estimates (`est`) for all tasks in the network graph.

## Acceptance Criteria
- Every task has a realistic hourly estimate in `est`.
- Inter-task blocking dependencies wired correctly in `.bridza/plan.json` under `deps`.
