# Squash commits — a final stage in every flow

## What

A new built-in stage, `squash` / "Squash commits", appended as the **last stage of every flow** in every pipeline. It is mechanical — no AI tool runs — and it collapses every commit the task branch carries ahead of its target branch into **one** commit, folding any uncommitted worktree changes in with them. The tree is unchanged; only history shrinks.

## Why

Every stage writes a prompt commit and a result commit (`bridza(<pipeline>/<stage>): …`), so a three-stage task reaches its target branch with 6+ commits, and a full-SDLC task with far more. `finalizeTask` hides that only for its default `style: "squash"`; the `merge` and `rebase` styles, and `createPR` (which pushes the branch for GitHub to merge), put the whole stage-by-stage history onto the target branch. Squashing as an explicit, visible stage means the branch is one commit before it lands — by whichever path lands it — and the user can see, re-run, and gate that step like any other.

## How

### `core/domain.js`

- Export the stage def:
  ```js
  export const SQUASH_STAGE = { id: "squash", name: "Squash commits", kind: "squash", tool: "",
    gate: "one commit ahead of target", systemPrompt: "",
    outputs: [{ name: "one commit", note: "the whole branch, squashed" }] };
  ```
- Export `withSquash(stages)` — appends `SQUASH_STAGE` (or its id, for id lists) unless already present, never inserts it anywhere but last.
- `pipelineFlows()` returns every flow with `withSquash(f.stages)`. One change point covers built-in, user-edited, and imported flows, so no flow definition has to repeat the stage.

### `server/bridza-store.js`

- Where a task's stage list is resolved from its metadata (`readBoard`, ~line 521), wrap the result in `withSquash(...)` so **tasks already in flight** gain the step as their last stage, not just newly created ones.

### `server/bridza-run.js` — `runStage()`

Intercept the squash stage before the tool is resolved (`resolveRunnableTool`), and run it mechanically in the task worktree. Everything around it — plan gate, worktree creation, tracking record, timeline, event stream, automate chaining — stays as is:

1. Resolve `target = taskTarget(root, pipeline, task)` and `base = git merge-base <target> HEAD`.
2. Nothing to do (`base === HEAD` and the worktree is clean) → finish `done`, exit 0, message "already one commit ahead of <target>".
3. Write this stage's run record into the task metadata in the worktree, exactly like other stages.
4. `git add -A` → `git reset --soft <base>` → `git add -A` → commit, with the bridza identity used elsewhere in this file.
5. Commit message: subject `bridza: squash <pipeline>/<task> · #<ref> "<title>" → <target>`, body listing the squashed commit subjects oldest-first. The subject deliberately does **not** use the `bridza(<pipeline>/<stage>):` form, so `stageOfSubject` never mistakes it for a stage commit.
6. Emit `{t:"commit", phase:"result", sha}` and end `status: "done"`, exit 0.

Failures (not a git repo, target branch missing, no merge-base, commit fails) end exit 1 with the error recorded in tracking, and leave the branch untouched.

### Re-runs

- Re-running squash on an already-squashed branch is a no-op success.
- Running an earlier stage again after a squash appends new commits on top of the squash commit; re-running squash collapses them again.
- Accepted consequence: once squashed, per-stage commit boundaries are gone, so a re-run of an earlier stage no longer rewinds that stage's previous commit (`lastValidCommitBefore` returns the squash commit) — it stacks instead. The squash stage is the last stage precisely because of this.

### Assumption

Applied to every flow uniformly — every flow commits files to its branch, so every flow benefits. No per-flow opt-out.

## Out of scope

Changing `finalizeTask` or `createPR` behavior; running squash automatically on finalize; rewriting history already on the target branch.

## Verification

- New tests in `src/app/__tests__/bridza-run.test.js`: a multi-commit branch squashes to one commit with an identical tree; uncommitted changes are folded in; a second run is a no-op; a missing target errors without touching the branch; `finalizeTask` still lands the result.
- A domain test asserting every built-in flow's last stage is `squash`.
- `pnpm test`, `pnpm lint`, `pnpm build` pass.
