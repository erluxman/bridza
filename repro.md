# Repro — a conflicting merge is never handed to an AI agent

Task #49 · `engineering/when-merging-to-main-does-not-happen` · stage `repro`

## Summary

`finalizeTask()` merges a task branch with raw git commands. When the merge is
clean it lands. When git reports a conflict, finalize **stops**, keeps the paused
merge, and returns `{ conflict: true, files, dir }` to the UI, which offers three
buttons: *Resolve in VS Code*, *Finish merge*, *Abort merge*. Every one of those
requires the **human** to decide each hunk.

There is exactly one AI hook in the whole finalize path — `aiCommitMessage()`
(`server/bridza-run.js:1082`) — and it only ever writes **commit-message prose**.
No code path asks claude/opencode to resolve the conflicted hunks. The reporter's
ask ("merge it with an AI like Claude or OpenCode rather than hard commands") is
simply not implemented.

## Reproduction

### Steps (UI)

1. Open a task whose branch has diverged from its target on the same lines.
2. Press **Finalize** (`src/app/features/task.jsx:177`).
3. Observed: the `CONFLICT` dialog opens — *"N files conflict on main … Open them
   in VS Code and pick what to keep"*. Nothing consulted an AI.

### Steps (real branches in this repo — read-only, no scratch repo needed)

`finalizeTask` shells out to `git merge --squash <branch>` (`:1175`).
`git merge-tree` takes the identical inputs and reports the identical outcome,
so the conflicting merge is reproducible without mutating anything:

```
$ git merge-tree --write-tree --name-only main \
    bridza/engineering/reduce-the-amount-of-commits-for-the ; echo "exit=$?"

1cb6e422c73b8e4d2861e366ea196e0da1e8094a
review.md
src/app/__tests__/bridza-store.test.js

Auto-merging review.md
CONFLICT (content): Merge conflict in review.md
Auto-merging server/bridza-store.js
Auto-merging src/app/__tests__/bridza-store.test.js
CONFLICT (content): Merge conflict in src/app/__tests__/bridza-store.test.js
exit=1
```

Branch tips used: `main` = `489462e`, task branch = `3bfc821`; the two have
**diverged** (`git merge-base --is-ancestor` → false). `server/bridza-store.js`
auto-merges; two files conflict. That non-zero exit is precisely what throws
inside finalize's `try` and drops it into the conflict branch at `:1187`.

**The conflict is trivially resolvable** — one hunk, purely additive, both sides
appending a test block at EOF:

```
$ git cat-file -p 1cb6e42…:src/app/__tests__/bridza-store.test.js | grep -n '<<<<<<<\|=======\|>>>>>>>'
576:<<<<<<< main
642:=======
643:>>>>>>> bridza/engineering/reduce-the-amount-of-commits-for-the
```

```
});

<<<<<<< main
// Archiving a card used to write the flag onto the task's bridza/* branch,
…
});

=======
>>>>>>> bridza/engineering/reduce-the-amount-of-commits-for-the
// #37 — one user action used to leave 4–5 commits behind …
```

Keep both blocks and it's done — `review.md` (task #37) says so itself: *"The
resolution is purely additive (include both test blocks)."* An agent resolves
this in one shot; the app instead launches VS Code and waits for a person.

### Headless driver (written, not executed)

`.bridza/pipelines/engineering/when-merging-to-main-does-not-happen/repro/repro.mjs`
builds a scratch repo with a deliberate conflict, calls `finalizeTask()` exactly
as the button does, and counts AI invocations via a `BRIDZA_TOOL_OVERRIDE` spy.
It runs two scenarios to isolate the bug:

- **A** — conflicting finalize, clean worktree → `conflict: true`, **0** AI calls.
- **B** — same conflict but with a pending worktree edit → the AI spy **is**
  invoked (for the autocommit message), and the conflict is *still* unresolved in
  the same run. Same function, same process: the AI is reachable, it's just never
  asked about the conflict.

```
node repro.mjs <path-to-this-checkout> [scratch-dir]
```

**Not executed**: `node` requires approval in this non-interactive session
(`node -e "console.log(1)"` → *"This command requires approval"*), and
`node_modules` is absent in this worktree so `vitest` can't run either. Writes
and `mkdir` outside the working directory are also denied, so the scratch repo
couldn't be staged by hand. The git-level reproduction above therefore carries
the evidence — it drives the same `git merge` that finalize drives, on real
branches — and the script is left for the `fix` stage as a before/after check.

## Observed vs expected

| | Observed | Expected |
|---|---|---|
| Clean merge | lands, AI writes the commit message | unchanged |
| **Conflicting merge** | **finalize aborts to a dialog; user resolves each hunk in VS Code** | **claude/opencode attempts the resolution first, guided by the repo's merge requirements/guidelines; the human is the fallback, not the default** |
| AI calls during a conflicting finalize | **0** | ≥1 (a resolve attempt) |
| Trivial additive EOF conflict | manual | auto-resolved |
| Multiple commits | merged via hardcoded `--squash` / `--no-ff` / `--rebase` | AI may fold them into one coherent commit |

## Root cause

**The conflict branch of `finalizeTask` is a dead end with no AI step.**

`server/bridza-run.js:1154-1199` — step 4 runs one hardcoded git command per
style and treats a conflict as a terminal outcome to *report*, never to *repair*:

| Line | Code | Role |
|---|---|---|
| `:1175` | `git(mwt, ["merge", "--squash", branch])` | hardcoded merge, throws on conflict |
| `:1179` | `git(mwt, [...ident, "rebase", target, branch])` | ditto |
| `:1182` | `git(mwt, [...ident, "merge", "--no-ff", "-m", msg, branch])` | ditto |
| `:1188` | `const files = conflictedFiles(mwt)` | conflict detected… |
| `:1195` | `return { ok: false, conflict: true, target, style, files, dir: mwt, … }` | …and handed straight to the UI. **No resolve attempt between these two lines.** |

The AI surface that *does* exist is message-only:

```
$ grep -n "aiCommitMessage" server/bridza-run.js
1082:function aiCommitMessage(wt) {                  ← "Write ONLY a single concise git commit message line…"
1115:  const msg = aiCommitMessage(twt) || "bridza: commit pending changes before finalize"
1145:  const msg = … || aiCommitMessage(root) || "bridza: commit before finalize"
```

Both call sites are *pre-merge* (step 1 autocommit, step 3 dirty-target commit).
Neither runs after `git merge` fails. A repo-wide search finds no conflict-resolution
wiring at all:

```
$ grep -rn "aiResolve\|resolveWithAi\|aiConflict\|ai_resolve" server/ src/ core/
(no matches)
```

**Downstream, everything assumes a human did the work.** `finishConflict`
(`:1208`) hard-refuses while any file is still unmerged (`:1212`,
*"N file(s) still conflict — resolve them in the editor first"*), and the UI's
only forward path is the editor handoff — `ConflictDialog`
(`src/app/features/task.jsx:496`) with *Resolve in VS Code* / *Finish* / *Abort*,
its own comment (`:489`) framing the design as *"hand the RESOLUTION over to VS
Code"*. The `/api/bridza/conflict/*` endpoints (`server/bridge.js:332-349`) are
open/finish/abort — there is no resolve endpoint.

Secondary point from the report ("merge multiple commits into one using AI
without hardcoded objects"): the merge style is a fixed enum threaded from the UI
through `bridge.js:330` into the three branches above, so squashing is a
mechanical `--squash` rather than anything that reasons about the commits.

## Notes for the fix stage (nothing fixed here)

- The insertion point is a single gap: `bridza-run.js` between `:1188`
  (`conflictedFiles`) and `:1195` (the `conflict: true` return). Attempt an AI
  resolve there; fall through to today's return when it fails or is unavailable.
- `aiCommitMessage` (`:1082`) is the working template for invoking a tool —
  `resolveTool(id)` over `["opencode", "claude"]`, `execFileSync` with a timeout,
  graceful `null` on failure. Reuse that shape; the agent must run with `cwd` set
  to the paused merge dir (`mwt`), which already holds the markers.
- After any AI attempt, re-check `conflictedFiles(mwt)`: markers removed and
  index staged → continue to `finishConflict`; anything left → return the
  conflict as today. Never report success while `<<<<<<<` remains in a file.
- `BRIDZA_TOOL_OVERRIDE` (`:507`) is how the tests stub the tool without LLM
  cost — a stub that rewrites the conflicted file is how to test the resolve path.
  Existing tests to extend: `src/app/__tests__/bridza-run.test.js:418`
  (`describe("finalize → merge conflict")`), which currently *asserts* the manual
  outcome (`:440` `expect(r.conflict).toBe(true)`) and will need a no-tool case
  kept plus AI-resolved cases added.
- Keep the escape hatches: the VS Code handoff and Abort must survive as the
  fallback when the agent declines or the resolution looks wrong. The user asked
  for AI *first*, not AI *only*.
- `pendingConflict` / re-entrancy (`:1121-1132`) must keep working — an AI attempt
  that half-resolves must not strand a worktree that a second Finalize press then
  trample. `:1193` ("NEVER `cleanup()` here") still applies.
- `node_modules` is absent in this worktree — install before running the suite.

**Nothing was fixed in this stage.**
