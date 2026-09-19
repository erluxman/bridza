# Squash commits — Acceptance

## Stage exists in every flow

- [ ] Every built-in flow (all pipelines) ends with a stage `squash` named "Squash commits"
- [ ] A custom or imported flow also gets it as its last stage, without editing the flow
- [ ] It appears exactly once per flow, always last, even if a flow is edited and saved again
- [ ] A task created before this change shows "Squash commits" as its last stage

## Squashing

- [ ] Running the stage on a branch with N commits ahead of its target leaves exactly 1 commit ahead
- [ ] The working tree / file contents after the squash are byte-identical to before
- [ ] Uncommitted changes in the task worktree are folded into that single commit
- [ ] The commit subject names the task (`bridza: squash <pipeline>/<task> · #<ref> "<title>" → <target>`) and the body lists the squashed commit subjects
- [ ] Commits already on the target branch are untouched

## Behaviour

- [ ] No AI tool is spawned for this stage (works with no tool installed)
- [ ] Running it twice in a row succeeds; the second run changes nothing
- [ ] Running an earlier stage after a squash adds commits on top; re-running squash collapses them back to one
- [ ] Tracking records the stage as `done` and it appears in the task timeline like any other stage
- [ ] It runs as part of "automate" (run all stages) as the final step

## Failure handling

- [ ] Missing target branch → stage fails with a clear error, branch history unchanged
- [ ] Not a git repo / no merge-base → stage fails with a clear error, branch history unchanged
- [ ] A failed run is recorded as failed in tracking (not silently done)

## Downstream

- [ ] `Finalize → main` after a squash still lands the work on the target branch
- [ ] A PR created after a squash shows a single commit

## Verification commands

- [ ] `pnpm test` passes
- [ ] `pnpm lint` passes
- [ ] `pnpm build` passes
