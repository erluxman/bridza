# Decide the merge method and the finalize default

## Intent
Pick ONE merge method for landing a task branch on its target branch (`main`
for almost every task), and state the default `finalizeTask` must use. Close the
Decision section of `docs/adr/0005-task-branch-merge-strategy.md` opened by
[[merge-strategy-goal-ranking]], using its ranking as the tie-breaker.

The three candidates already implemented in `finalizeTask`
(`server/bridza-run.js:1174-1183`):
- `"squash"` — `git merge --squash` + one commit. Today's default. Collapses
  every per-run commit; the shas in `tracking[].runs` become unreachable.
- `"merge"` — `git merge --no-ff -m <msg>`. One merge commit on the target,
  per-run commits stay reachable as the merge's second parent.
- `"rebase"` — `git rebase target branch` + `merge --ff-only`. Replays every run
  commit onto the target: maximum noise AND it rewrites the shas the ledger
  recorded, so it loses reproducibility too.

## Acceptance Criteria
- [ ] ADR 0005's Decision section names exactly ONE method as the default, in
      one unambiguous sentence.
- [ ] The default is expressed as the concrete code change it implies —
      the `style = "squash"` parameter default at `server/bridza-run.js:1100`.
- [ ] Each rejected candidate gets a Consequences entry saying what it costs
      against the goal ranking. `rebase` must be addressed explicitly: it is the
      one option that loses BOTH goals.
- [ ] States whether the non-default methods stay reachable at all (kept as
      per-finalize options, or removed from the codepath). If kept, say who
      chooses and when — this is the input to [[finalize-merge-style-surface]].
- [ ] States the merge commit's subject format. The existing one
      (`server/bridza-run.js:1169-1173`) already carries pipeline/task, `#ref`
      and title — keep or amend it deliberately, don't leave it undescribed.
- [ ] Explicitly notes the conflict behaviour is unchanged: a conflicting
      finalize is a third outcome, not a failure (`bridza-run.js:1189-1195`), and
      the chosen method must not alter that contract.
- [ ] ADR status moves `proposed` → `accepted`.
