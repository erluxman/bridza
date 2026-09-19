# Auto-advance chain registry (server truth)

## What

The server tracks live per-stage runs in an in-process registry (`ACTIVE_RUNS`
in `server/bridza-run.js`) but does not track the auto-advance *chain* that
drives them. Add a chain registry with the same lifecycle discipline: a chain is
registered before its first stage and removed only when it ends (all stages
done, a stage failed, or it was stopped). The project-state payload reports
active chains alongside active runs, so any client can see "this task is being
auto-advanced, on stage i of n".

## Why

Today only the client that pressed "Auto-advance" knows a chain is running, and
only while that component stays mounted. After navigating away and back — or
from a second window — the UI shows just a single "LIVE RUN", so auto-advance
looks off while it keeps going. The server must be the truth for "is this task
auto-advancing, and where is it". The UI sub-tasks
(`auto-advance-state-truth-toggle`, `auto-advance-progress-badges`,
`auto-advance-stop-and-resume`) consume this.

## How

- `server/bridza-run.js`: add `ACTIVE_CHAINS`, a `Map` keyed
  `"<pipeline>/<task>"` (one chain per task), next to `ACTIVE_RUNS`.
- Record shape: `{ pipeline, task, stage, index, count, phase, startedAt }`,
  plus `stoppedAt` (the stage id) once a stage fails or the chain is stopped.
  `phase` is `"running"` or `"stopped"`.
- Export `listActiveChains()` — same shape as `listActiveRuns()`, stripping any
  internal handles/flags.
- `automateTask`: register the chain right after the `{t:"automate",
  phase:"start"}` emit; update `stage`/`index` on every `phase:"stage"` and
  `phase:"skip"` (a skipped stage advances the index without running the tool);
  on failure set `phase:"stopped"` + `stoppedAt`; delete the record in a
  `finally`-style path so *every* exit (success, failure, stop, throw) removes
  it, immediately after the final `{t:"end", automate:true}` is emitted.
- `stopRuns(pipeline, task)` (no `stage` argument): also stops the chain — mark
  it stopped, kill the current stage run, and make the loop exit instead of
  starting the next stage (chain entry carries a stop flag the loop checks).
  `stopRuns(pipeline, task, stage)` keeps today's single-run semantics and does
  not touch the chain.
- `server/bridge.js`: the project-state response (`running: listActiveRuns()`,
  line ~174) also carries `chains: listActiveChains()`.
- `automateTask` takes an optional injected stage runner (defaulting to
  `runStage`) so tests drive the lifecycle without spawning a tool.
- Tests in `src/app/__tests__/` (vitest, alongside the existing `automateTask`
  test in `plan.test.js`) cover register → advance → skip → fail/stop → removal.

Out of scope: any UI change (badges, toggle, resume), persisting chains across
server restarts, more than one concurrent chain per task, and changes to
single-run stop behaviour.
