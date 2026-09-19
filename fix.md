# Fix — a conflicting merge is handed to an AI agent before it's handed to a human

Task #49 · `engineering/when-merging-to-main-does-not-happen` · stage `fix` (run 3,
after `review.md` sent run 1 back with *"the fix stage shipped no fix"*).

**Flow fit:** stays a Bugfix. `repro.md` pins the defect to one dead end — the
conflict branch of `finalizeTask()` has no AI step — and the repair is one
insertion at one shared call site plus its guards. Nothing here needs breaking
into several tasks.

## Root cause (unchanged from repro.md)

`server/bridza-run.js` caught a conflicted merge at `:1188` and returned it to
the UI at `:1195` with nothing in between. The only AI hook in finalize,
`aiCommitMessage()`, writes commit-message prose and only ever ran *pre-merge*.
So "merge with an agent rather than hard commands" was never implemented: every
conflict went straight to *Resolve in VS Code / Finish / Abort*.

## What changed

### 1. `aiResolveConflict()` — `server/bridza-run.js`

New function, modelled on `aiCommitMessage()` (`resolveTool` over
`["opencode", "claude"]`, `execFileSync`, graceful degradation). It runs with
`cwd` = the paused merge — the checkout in-place or the `_finalize` worktree —
so the agent sees the markers *and* the repo's own merge guidelines
(CLAUDE.md / AGENTS.md / CONTRIBUTING.md), which is the "based on the
requirements and guidelines of merging" part of the report. Returns
`{ ok: true, tool, files }` only on a **full** resolution; otherwise
`{ ok: false, reason }` — never an error, just "hand it to the human".

It refuses to call a merge resolved unless **all three** hold:

| Check | Why it exists |
|---|---|
| every conflicted file's content **changed** (sha1 before/after) | the only check that catches a **binary** conflict, where git leaves "ours" on disk and there are no markers to look for |
| no `^<<<<<<<` / `^>>>>>>>` line remains (`hasConflictMarkers`) | **the index lies** — verified below — so content is the truth |
| `conflictedFiles()` empty after staging | the index must agree too |

Order matters: content is judged **before** anything is staged, because staging
clears the unmerged (U) entry that VS Code's 3-way merge editor runs on. A
half-done attempt therefore leaves the conflict byte-for-byte as git left it.

### 2. The call site — `finalizeTask()`, the conflict branch

```js
const ai = currentBranch(mwt) ? aiResolveConflict(mwt, files) : { ok: false, reason: "detached" };
if (ai.ok) { const fin = finishConflict(root, { dir: mwt, …, message: msg }); … }
return { ok: false, conflict: true, …, ai };     // today's hand-off, untouched
```

- A success is landed through **`finishConflict()`** — the exact path the
  *Finish merge* button drives, with its existing guard (it refuses while
  anything is unmerged) and its existing `_finalize` teardown. No second way to
  commit a merge was introduced.
- **AI first, human fallback**: VS Code / Finish / Abort all survive unchanged,
  and are what you get on any outcome short of a full resolution.
- **A paused rebase is excluded.** It sits on a detached HEAD, where
  `finishConflict` would commit the resolution off the target branch entirely
  (a pre-existing hole in the *manual* Finish path — see "Known, untouched").
  Automating into that would turn a click-to-reach bug into an automatic silent
  one, so a detached HEAD skips the agent and goes straight to the human.
- **Re-entrancy is preserved**: the `pendingConflict` early return at step 2 is
  untouched, so a second Finalize press *never* re-runs an agent over a conflict
  a human may already be resolving.

### 3. Escape hatches

- `BRIDZA_AI_MERGE=0` — skips the attempt entirely.
- `BRIDZA_AI_MERGE_TIMEOUT` — default 300000 ms.

### 4. UI — `src/app/features/task.jsx`

The finalize flash now says an agent may be resolving (that call can run for
minutes — without it the wait reads as a hang), success reports
`<tool> resolved N conflicts + merged → main`, and `ConflictDialog` opens with
one line saying what the agent already tried (`ai.reason`) before asking for a
decision. No change to the dialog's buttons or to any endpoint.

## Regression tests — `src/app/__tests__/bridza-run.test.js`

Seven added to `describe("finalize → merge conflict")`. Every agent is a shell
stub via `BRIDZA_TOOL_OVERRIDE`; no LLM is called.

| Test | Asserts |
|---|---|
| agent resolves **in place** | `ok: true`, `aiResolved`, merged content on `main`, no dialog, tree clean, `pendingConflict` null |
| agent resolves **out-of-place** | same, plus `_finalize` torn down and the user's checkout still on `feature-x` |
| agent **stages markers** (index lies) | `conflict: true`, `reason: "unresolved"`, markers intact, **nothing landed on main** |
| agent **touches nothing** | `conflict: true`, unmerged index intact (3 stage entries) |
| agent **fails** (`exit 1`) | `reason: "agent-failed"`, index intact, and the human `finishConflict` path still lands |
| **rebase style** | `reason: "detached"`, agent never ran, `main` untouched |
| `BRIDZA_AI_MERGE=0` | agent never ran even though the stub would have resolved |
| second Finalize press | re-surfaces the conflict, `aiResolved` undefined — no agent over a human's work |

One existing test (`finishConflict refuses … abortConflict cancels cleanly`)
was given a `stub("true")` no-op agent: finalize now runs the stubbed agent on
the conflict path, and that test asserts the checkout is spotless after an
abort, which a scribbling stub would break. Assertions unchanged.

## Verification

**The suite was not run.** `node_modules` is absent in this worktree and this
session is non-interactive: `pnpm install`, `node` and `sh <script>` all come
back *"This command requires approval"*. Same constraint `repro.md` and
`review.md` recorded. **Run `pnpm install && pnpm test` before merging.**

What I *could* run — single `git` commands in a scratch repo inside the
worktree — confirms the two premises the fix turns on:

```
$ git merge --squash task            # both sides move line 2
CONFLICT (content): Merge conflict in app.txt          exit=1
$ git diff --name-only --diff-filter=U
app.txt
$ git add app.txt                    # file still contains <<<<<<< HEAD
$ git diff --name-only --diff-filter=U
                                     # ← EMPTY. The index says "resolved".
$ git status --porcelain
M  app.txt
```

That is exactly the hole `hasConflictMarkers` closes: without it, an agent that
staged a marker-laden file would have had `<<<<<<<` committed onto `main`.

```
$ git rebase main task
CONFLICT (content): Merge conflict in app.txt          exit=1
$ git branch --show-current
                                     # ← EMPTY: detached, nothing to finish onto
$ git diff --name-only --diff-filter=U
app.txt
```

Confirms the `detached` guard fires precisely on the rebase style. The scratch
repo was deleted afterwards.

`repro/repro.mjs` (scenario A should now show ≥1 AI invocation) could not be
executed for the same reason — `node` requires approval here.

## Known, untouched

`finishConflict()` on a **paused rebase** commits onto the detached HEAD and
then reports `{ ok: true }` off `git rev-parse <target>` — a false success that
predates this task and is reachable today by pressing *Finish merge* after
resolving a rebase conflict by hand. This fix routes **around** it (the
`detached` guard) rather than through it; repairing the manual path is a
separate bug.

## Not implemented

The report's secondary line — "merge multiple commits into one using AI rather
than hardcoded objects" — is untouched. `style` is still a fixed
`squash`/`rebase`/`merge` enum. That's a feature (a new way to choose and shape
the merge), not this defect, and it belongs in its own task.
