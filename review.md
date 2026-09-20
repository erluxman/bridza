# Review — Commands sent to cloud are not responding for some reason

Branch `bridza/engineering/commands-sent-to-cloud-are-not` → lands on `main`.

**Verdict: approved.** The fix successfully addresses the root cause documented in `repro.md` by introducing a robust timeout mechanism with process tree termination for `runStage`, regression tests pass successfully, sibling callers are unaffected, and the merge into `main` will be clean.

## 1. Root Cause & Fix Verification
- **Root Cause (`repro.md`)**: `server/bridza-run.js` spawned CLI tools (`opencode`, `claude`) using `spawn` without a timeout. If the cloud AI provider hung or was unresponsive, `runStage` waited indefinitely and the interface stayed stuck.
- **Fix**: Added configurable `timeout` parameter (default 120,000ms / 120s) in `server/bridza-run.js`, coupled with `setTimeout` and `killTree(child)` on timeout to gracefully fail with a `"timeout"` error code.
- **Verification**: The implemented regression test confirms that tasks exceeding the timeout fail correctly with status `"failed"` and errorKind `"timeout"`.

## 2. Regression Check in Sibling Callers
- Sibling caller `automateTask` in `server/bridza-run.js` invokes `runStage` and correctly handles failure/timeout results.
- All 234 unit and integration tests passed successfully (`npm test`).

## 3. Merge Readiness (into `main`)
- **Branch Diff**: `git diff main...HEAD` shows only changes related to `server/bridza-run.js`, unit tests in `src/app/__tests__/bridza-run.test.js`, and task metadata/docs.
- **Merge Tree**: `git merge-tree main HEAD` reports a clean merge with **0 conflicts**.
- **Landing Branch**: All references and target naming correctly point to `main`.
- **Verdict**: The branch is fully merge-ready into `main`.
