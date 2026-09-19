# Review — Auto-advance chain registry (server truth)

Branch: `bridza/engineering/auto-advance-chain-registry`
Reviewed against: `main`

## Acceptance Check

- [x] Invoking `/api/bridza/automate` for a task with 3 incomplete stages
      registers one active chain; the project-state payload reports it as
      `{ pipeline, task, stage, index, count, phase: "running", startedAt }`.
      → `automateTask` (bridza-run.js:933-940) registers chain in `ACTIVE_CHAINS` Map before loop, bridge.js:174 includes `chains: listActiveChains()` in payload.
- [x] As each stage finishes, the record's `stage`/`index` advance to the stage
      now running; a stage skipped because the branch tip already marks it done
      advances the index without running the tool.
      → bridza-run.js:951-953 updates `chain.stage` and `chain.index` each iteration; skip path (lines 957-964) advances index via loop counter.
- [x] A failed stage sets `phase: "stopped"` with `stoppedAt` = that stage, and
      the chain is removed once the final `{t:"end", automate:true}` is emitted.
      → bridza-run.js:972-976 sets `phase: "stopped"` and `stoppedAt` on failure; line 982 deletes in finally block after end emit (line 979).
- [x] `stopRuns(pipeline, task)` during a chain removes both the chain and its
      current stage run from the registry, the stage records "stopped", and no
      later stage starts.
      → bridza-run.js:450-453 marks chain stopped + sets `chain.stop = true`; loop checks at line 945 and bails before next stage.
- [x] `stopRuns(pipeline, task, stage)` behaves exactly as today for a single
      manual run and leaves no chain state behind.
      → bridza-run.js:448-460: only stops chain when `!s` (no stage arg), preserving existing 3-arg behavior.
- [x] A chain that completes every stage leaves no entry in the registry, and
      the payload's `chains` is empty.
      → bridza-run.js:982 deletes in finally after success path (line 979).
- [x] Unit tests exercise register → advance → skip → stop → end with an
      injected fake stage runner (no tool spawned), asserting registry/payload
      contents at each step.
      → `src/app/__tests__/auto-advance-chain.test.js` has 5 tests covering all paths; `automateTask` accepts `runStageImpl` param (line 929).
- [x] `pnpm test`, `pnpm lint`, and `pnpm build` all pass.
      → test: 220 passed, lint: clean, build: succeeds (pre-existing chunk-size warning only).

## Over-Engineering Analysis

- **Unused flexibility:** None. `ACTIVE_CHAINS` is a minimal Map parallel to `ACTIVE_RUNS`, exactly one entry per active chain, no config surface.
- **Reinvented stdlib:** None. Uses standard `Map` with `set/get/delete` — idiomatic for in-process registry.
- **Single-caller abstractions:** None. `listActiveChains()` has exactly one caller (bridge.js:174), but it's the canonical public export for the server truth. Could be inlined but the pattern matches `listActiveRuns()` exactly, so consistency wins.
- **Verdict:** Minimal, surgical implementation. Nothing to delete.

## Merge Readiness

- `git diff main...HEAD` touches: `server/bridge.js`, `server/bridza-run.js`, `src/app/__tests__/auto-advance-chain.test.js`, `acceptance.md`, `spec.md`, plus Bridza stage plumbing under `.bridza/`.
- **Conflict:** `acceptance.md` and `spec.md` conflict with `main`. Main has a merged task (`number-prefix-contract`) that overwrote these files with different content. The task's branch was created before that merge, so the merge-base has yet-another task's content (`highlight-running-task-in-sidebar`).

  ```
  $ git merge-tree --write-tree main HEAD
  CONFLICT (content): Merge conflict in acceptance.md
  CONFLICT (content): Merge conflict in spec.md
  ```

- **Resolution:** Accept either: (a) the HEAD version (auto-advance chain registry spec/acceptance) — appropriate since the new task owns these files, OR (b) keep main's version and delete these files from the branch since the task is complete without modifying the root-level spec files (both tasks' real spec lives under `.bridza/pipelines/engineering/<task>/`). Option (b) is cleaner — the root `acceptance.md`/`spec.md` are legacy task artifacts; the canonical spec lives in the task's folder.

- Outputs and docs name `main` as the landing branch (no stale branch references in generated docs).

- **Merge into `main` will NOT be clean** — requires resolving the two file conflicts above. The implementation code (`server/bridza-run.js`, `server/bridge.js`, tests) merges cleanly.