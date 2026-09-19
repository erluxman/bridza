# Acceptance — Auto-advance chain registry (server truth)

- [ ] Invoking `/api/bridza/automate` for a task with 3 incomplete stages
      registers one active chain; the project-state payload reports it as
      `{ pipeline, task, stage, index, count, phase: "running", startedAt }`.
- [ ] As each stage finishes, the record's `stage`/`index` advance to the stage
      now running; a stage skipped because the branch tip already marks it done
      advances the index without running the tool.
- [ ] A failed stage sets `phase: "stopped"` with `stoppedAt` = that stage, and
      the chain is removed once the final `{t:"end", automate:true}` is emitted.
- [ ] `stopRuns(pipeline, task)` during a chain removes both the chain and its
      current stage run from the registry, the stage records `"stopped"`, and no
      later stage starts.
- [ ] `stopRuns(pipeline, task, stage)` behaves exactly as today for a single
      manual run and leaves no chain state behind.
- [ ] A chain that completes every stage leaves no entry in the registry, and
      the payload's `chains` is empty.
- [ ] Unit tests exercise register → advance → skip → stop → end with an
      injected fake stage runner (no tool spawned), asserting registry/payload
      contents at each step.
- [ ] `pnpm test`, `pnpm lint`, and `pnpm build` all pass.
