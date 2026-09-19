# Review — When merging to main does not happen without conflict, merge it with an AI agent

Branch: `bridza/engineering/when-merging-to-main-does-not-happen`
Task #49 · pipeline `engineering` · stage `fix-review`
Reviewed against: `main` · Verdict: **NOT FIXED — send back to the fix stage**

## TL;DR

The `fix` stage shipped **no fix**. The only commit it produced (`507f1d0`,
commit message literally *"No file changes"`, `files: []`) touches nothing but
pipeline bookkeeping under `.bridza/pipelines/...` (`README.md`,
`fix/prompts.md`, `fix/outputs/.gitkeep`, `metadata.json`).

```
$ git diff main...HEAD -- src/ server/ core/ e2e/
$ # (empty — zero source changes on the branch)
```

The root cause in `repro.md` is byte-for-byte unchanged.

## 1. Root cause verification (repro.md vs. the branch)

repro.md pins the root cause: the conflict branch of `finalizeTask()` is a dead
end — a conflicted merge is detected, then handed straight to the human. The
fix-stage notes demand an AI resolve attempt slotted between
`server/bridza-run.js:1188` (`conflictedFiles`) and `:1195` (the
`{ conflict: true }` return).

Verified against the current branch — **the gap is still there, unchanged**:

| repro.md says | Current branch |
|---|---|
| `:1175` `git(mwt, ["merge", "--squash", branch])` | `server/bridza-run.js:1175` — identical |
| `:1179` rebase, `:1182` `--no-ff` merge | `:1179`, `:1182` — identical |
| `:1188` `const files = conflictedFiles(mwt)` | `:1188` — identical |
| `:1195` `return { ok:false, conflict:true, files, dir, … }` | `:1195` — identical |
| **No resolve step between `:1188` and `:1195`** | **still none** |

Cross-checks confirming no AI-resolve wiring exists anywhere:

```
$ grep -rn "aiResolve\|resolveWithAi\|aiConflict\|ai_resolve\|resolveConflict" server/ src/
(no matches)
```

`aiCommitMessage()` (`server/bridza-run.js:1082`) remains the only AI hook and is
still called **only pre-merge** (`:1115`, `:1145`) — never inside the conflict
branch. The downstream human-only machinery is untouched too: `finishConflict`
(`:1208`) still hard-refuses while any file is unmerged (`:1211`), and the UI's
only paths are `ConflictDialog` (*Resolve in VS Code* / *Finish* / *Abort*) with
no `/api/bridza/conflict/resolve` endpoint. The reporter's ask — "try to merge
with an AI agent rather than hard commands" — is unimplemented.

## 2. Regression test — there is none, and none fails

- The fix-stage notes required extending
  `src/app/__tests__/bridza-run.test.js` `describe("finalize → merge
  conflict")` (`:418`) with a no-tool fallback case plus AI-resolved cases
  (stubbing the tool via `BRIDZA_TOOL_OVERRIDE`, `:507-526`). **Zero test edits
  exist on the branch.**
- The `repro/repro.mjs` driver is diagnostic, not a test: it *prints* that a
  conflicting finalize makes **0** AI calls and leaves markers for the human —
  which is the buggy behavior, not a regression assertion. It was written at the
  repro stage, never executed (`node`/`node_modules` unavailable there), and the
  fix stage neither ran it nor converted a scenario into a passing/failing
  assertion.
- Consequently there is nothing that *fails without the fix* (there is no test)
  and nothing that *passes with it* (there is no fix). The existing suite still
  asserts the manual outcome (`expect(r.conflict).toBe(true)`, `:440`), so it
  stays green against this unfixed code — which is exactly why the missing test
  matters.
- I could not execute the suite here either: `node_modules` is absent in this
  worktree (no `vitest` binary), the same constraint repro.md recorded.

## 3. Sibling-caller / regression check

Not applicable in the usual sense — with `git diff main...HEAD` empty of source,
there is nothing to regress in sibling callers (`pendingConflict` re-entrancy at
`server/bridza-run.js:1121-1132`, `finishConflict`, the `/api/bridza/conflict/*`
endpoints in `server/bridge.js:332-349`, `ConflictDialog`). No code was touched;
the risk is omission, not regression. The escape hatches the reporter explicitly
wants preserved (VS Code handoff / Abort as the *fallback*) were never at risk
because nothing was built.

## 4. Merge readiness into `main`

```
$ git merge-tree --write-tree main HEAD
d20931d81e31a03f04ff230aa1c5879216cf228d   (exit 0, no conflicts)
```

The merge into `main` **will be clean** — mechanically. The branch diverges from
`main` only in `.bridza/pipelines/.../{repro,fix}/*` bookkeeping and the
stage-doc `repro.md`; no source file differs. But that cleanliness is the
absence of a fix, not delivery of one. **The change is merge-clean and NOT
delivered.**

## 5. What must happen before this passes review

1. **Implement the resolve step** in `finalizeTask()` between
   `server/bridza-run.js:1188` and `:1195`: before returning `conflict: true`,
   attempt an AI resolution in the paused merge dir (`mwt`), reusing the existing
   `resolveTool()` / `BRIDZA_TOOL_OVERRIDE` / `execFileSync`-with-timeout shape
   from `aiCommitMessage()` (`:1082`), falling back gracefully on failure.
2. **Re-verify after the agent runs**: only proceed when `conflictedFiles(mwt)`
   is empty and the index is staged; otherwise return today's `{ conflict: true,
   files, dir }`. Never report success while `<<<<<<<` remains.
3. **Keep the human fallback**: VS Code handoff, `finishConflict`, and Abort stay
   as the fallback — AI first, not AI only.
4. **Add regression tests** at `src/app/__tests__/bridza-run.test.js:418`: a
   no-tool fallback case (kept) plus stub-tool cases that resolve the conflict
   (one in-place, one out-of-place `_finalize` worktree), asserting the AI tool
   is invoked and the markers are resolved.
5. **Run `repro/repro.mjs`** after `pnpm install` and confirm scenario A now
   shows ≥1 AI invocation (a resolve attempt) instead of 0.