# Acceptance matrix the merge strategy is verified against

## Intent
Turn the spec into Given/When/Then cases concrete enough that
`engineering/implement-merge-strategy` knows when it is done and
`engineering/verify-merge-strategy` has something to run. Without this, "clean
merge" and "context preserved" stay opinions.

Covers the decisions from [[merge-method-decision-adr]],
[[run-ledger-reachability-contract]], [[task-branch-deletion-policy]] and
[[finalize-merge-style-surface]].

## Acceptance Criteria
- [ ] Matrix written as Given/When/Then in `docs/11-merge-strategy.md`
      ("Acceptance"), in the style of `docs/03-test-cases.md`, with every case
      mapped to the spec section it enforces.
- [ ] The reachability case is executable and named as such: after finalize,
      `git cat-file -e <sha>` (or `git merge-base --is-ancestor`) succeeds for
      every sha in every stage's `runs[]`.
- [ ] The noise case is quantified against the budget set in
      [[merge-strategy-goal-ranking]] — an exact expected commit count on the
      target branch for a task with N run commits, not "fewer commits".
- [ ] Cases cover all three `finalizeTask` outcomes, which are distinct
      returns, not success/failure: `ok: true`, `needsResolve: true`
      (dirty target, `bridza-run.js:1138-1151`), and `conflict: true` with the
      `_finalize` worktree left in place (`bridza-run.js:1189-1195`).
- [ ] Includes the re-finalize case (finalizing a task twice) and the
      resume-after-conflict case via `finishConflict` (`bridza-run.js:1208`),
      asserting the archive ref's behaviour in both.
- [ ] Includes an in-place case (target branch is the repo's current checkout,
      `inPlace` at `bridza-run.js:1125`) and an out-of-place case, since they
      take different code paths.
- [ ] Each case names where it will live: a unit test in
      `src/app/__tests__/bridza-run.test.js`, or a manual step for
      `engineering/verify-merge-strategy`.
