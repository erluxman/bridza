# Fix — a conflicting merge is OFFERED to an AI agent, in the dialog, with its work on screen

Task #49 · `engineering/when-merging-to-main-does-not-happen` · stage `fix`
(run 4 — run 3 put the agent in, but ran it invisibly and automatically; this
run makes it the button the report actually describes.)

**Flow fit:** stays a Bugfix. One defect — a conflicted merge dead-ends at
*Resolve in VS Code / Finish / Abort* with no agent — repaired at one call site
plus the surface that drives it.

## Root cause (unchanged from repro.md)

`server/bridza-run.js` caught a conflicted merge and returned it to the UI with
nothing in between. The only AI hook in finalize, `aiCommitMessage()`, writes
commit-message prose and only ever ran *pre-merge*.

## What shipped this run, and why it changed

Run 3 resolved conflicts with an agent, but: it ran **automatically** inside
`finalizeTask()`, **blocking** on `execFileSync` for up to 300s, with **no
output** — the UI showed one static line for a wait that could last minutes, and
the user was never asked. Three things follow from that, all now fixed:

| | run 3 | now |
|---|---|---|
| Choice | agent ran itself before the dialog existed | **"✨ Fix with AI"** — a fourth button beside the three human ones |
| Progress | `execFileSync`, stdout discarded | `spawn` + ndjson stream; every line the agent prints lands in a terminal pane in the dialog, live |
| Completion | success → a flash; failure → dialog | dialog is a state machine: **idle → resolving → merged/failed**, and *merged* appears only after the merge is committed |

### 1. `aiResolveConflict()` — `server/bridza-run.js`

Rewritten as a streaming call: `{ kill, done }`, the same shape `termRun()` uses.
Emits `{t:"cmd"}` then `{t:"out"}` per chunk while the agent works (opencode's
JSON event stream is unwrapped to its prose/tool lines, as `runStage` does);
`done` resolves the verdict. `kill` reaps the whole process group.

The three acceptance checks are unchanged, and still run in this order — the
verdict is now in `aiVerdict()`:

| Check | Why it exists |
|---|---|
| every conflicted file's content **changed** (sha1 before/after) | the only check that catches a **binary** conflict, where git leaves "ours" on disk and there are no markers to look for |
| no `^<<<<<<<` / `^>>>>>>>` line remains | **the index lies** — `git add` on a marker-laden file clears its unmerged entry — so content is the truth |
| `conflictedFiles()` empty after staging | the index must agree too |

Content is judged **before** anything is staged: staging clears the unmerged (U)
entry that VS Code's 3-way merge editor runs on, so a half-done attempt leaves
the conflict byte-for-byte as git left it.

### 2. `resolveConflictWithAi()` — new, the button's whole job

Finds the paused merge, refuses a **detached HEAD** up front (a paused rebase —
`finishConflict` would commit the resolution off the target branch entirely),
streams the agent, and on a full resolution lands it through **`finishConflict()`**
— the exact path *Finish merge* drives, with its existing guard and `_finalize`
teardown. No second way to commit a merge was introduced.

### 3. `finalizeTask()` — no longer runs an agent

The conflict branch returns the conflict, as it did before #49, plus two new
fields for the dialog: `message` (the descriptive merge subject, so an AI or
*Finish merge* resolution commits under it instead of the generic fallback) and
`detached` (disables "Fix with AI" on a paused rebase).

### 4. Transport

`POST /api/bridza/conflict/ai-resolve` — ndjson, like `/run/stage` and
`/term/run`. `res.on("close", h.kill)`: closing the dialog aborts the fetch,
which kills the agent. Client: `api.aiResolveConflict(dir, body, onEvent, signal)`.

### 5. UI — `ConflictDialog`, `src/app/features/task.jsx`

Four buttons (`✨ Fix with AI` · `⧉ Resolve in VS Code` · `✓ Finish merge` ·
`Abort merge`), a `.term` pane that fills while the agent runs, `■ Stop the
agent` as the only control during a run, and a **MERGED** state naming the tool,
the file count and the commit — reached only after `finishConflict` returns ok.
Failure states say what happened (`AI_FAILED`) and hand back all four options.
Unmounting mid-run aborts the request, so no orphaned agent keeps writing into a
merge nobody is watching.

### 6. Escape hatches (unchanged)

`BRIDZA_AI_MERGE=0` skips the agent; `BRIDZA_AI_MERGE_TIMEOUT` (default 300000 ms).

## A data-loss bug found while verifying — also fixed

Driving the new endpoint over real HTTP **deleted the test repository**. The
bridge resolves the repo root through `git rev-parse --show-toplevel`
(`/private/var/…` on macOS) while the caller held the unresolved path
(`/var/…`): two strings, one directory. `finishConflict()`/`abortConflict()` read
that as "not the root, so it's a disposable worktree", and their teardown was
`git worktree remove --force` **with `fs.rmSync(recursive)` as the fallback** —
so the whole checkout went.

Both now delete nothing unless the directory really is a throwaway worktree
(`.git` is a *file* pointing at the parent repo, not a directory); `abortConflict`
returns an error instead. Regression test included, and verified to fail without
the guard. In the shipped app both paths come from the same resolution, so this
was not reachable from the UI — the blast radius made it worth closing anyway.

## Tests

`pnpm test` — **232 passed / 10 files**, and `pnpm lint` clean, `vite build` clean.
(run 3 shipped untested: `node_modules` was absent and the session couldn't run
anything. They have been run now.)

`src/app/__tests__/bridza-run.test.js` — the #49 block rewritten against
`resolveConflictWithAi`; every agent is a shell stub via `BRIDZA_TOOL_OVERRIDE`,
no LLM is called:

| Test | Asserts |
|---|---|
| finalize hands the conflict to the dialog | an agent that *would* resolve is **not** run by finalize; `message` + `detached` present |
| resolves in place | `ok:true`, streamed `cmd`/`out` events, merged content on `main`, clean tree, `pendingConflict` null |
| resolves out-of-place | same, plus `_finalize` torn down and the user's checkout still on `feature-x` |
| agent stages markers (index lies) | `unresolved`, markers intact, **nothing landed on main** |
| agent touches nothing | `unresolved`, unmerged index intact (3 stage entries) |
| agent fails | `agent-failed`, **stderr reaches the user**, index intact, human `finishConflict` still lands |
| **stop mid-merge** | `kill()` → `stopped`, conflict byte-for-byte intact |
| detached HEAD | refused, agent never ran, `main` untouched |
| `BRIDZA_AI_MERGE=0` | agent never ran though the stub would have resolved |
| already resolved by hand | `no-conflict` — the human's work is never overwritten |
| symlinked parent path | the repo survives teardown (the bug above) |

`src/app/__tests__/conflict-dialog.test.jsx` — new, the dialog itself:
the four buttons; `aiResolveConflict` is never called unprompted; the live
stream renders incrementally and **MERGED never shows before the end event**;
Stop aborts the signal; a failed attempt restores all four options and keeps the
log; a detached conflict disables the AI button; closing mid-run aborts.

End-to-end over real HTTP (scratch repo, stub agent, `handleApi`): events
arrived at +1 ms / +1009 ms / +2046 ms — real incremental progress — then the
verdict, then `{t:"end",ok:true}`, with `main` holding the merged content under
`bridza: finalize p/t1 → main` and a clean status.

## Known, untouched

- **`style: "rebase"` can't reach a conflict in-place at all**: it rebases a
  branch that is already checked out in the task's worktree, which git refuses
  outright (`finalizeTask` returns a generic error). Found by running the suite;
  run 3's rebase test asserted behaviour that never happened. The detached-HEAD
  guard is now tested against a hand-built paused merge instead. Separate bug.
- `finishConflict()` on a paused rebase would still commit onto the detached
  HEAD and report success off `git rev-parse <target>` — reachable today by
  resolving a rebase conflict by hand and pressing *Finish merge*. This fix
  routes **around** it; repairing the manual path is its own task.

## Not implemented

"Merge multiple commits into one using AI rather than hardcoded objects" —
`style` is still a fixed `squash`/`rebase`/`merge` enum. That's a feature (a new
way to choose and shape the merge), not this defect.
