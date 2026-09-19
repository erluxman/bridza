# Specify the run-ledger reachability contract

## Intent
Write the guarantee that makes the run ledger honest: **every sha recorded in
`metadata.json` → `tracking[<stage>].runs[].sha` must still be checkout-able
after the task is finalized.** Today nothing guarantees that — the record
survives, the git objects do not.

This is the spec section that turns [[merge-method-decision-adr]] into a
contract someone can verify, and it must hold for BOTH shapes the decision can
take:
- if the default is `--no-ff`, reachability comes free from the merge's second
  parent — say so, and say what still breaks it (branch deletion);
- if the default is `squash`, a ref must be planted on the pre-merge tip BEFORE
  the merge, e.g. `bridza/archive/<pipeline>/<task>`.

## Deliverable
`docs/11-merge-strategy.md` (new spec doc, sibling of the numbered docs in
`docs/`), section "Run-ledger reachability", citing ADR 0005 for the decision.

## Acceptance Criteria
- [ ] The contract is stated as one testable sentence naming
      `tracking[<stage>].runs[].sha` and the word *reachable*.
- [ ] Defines the archive ref: exact name template
      (`bridza/archive/<pipeline>/<task>`), whether it is a tag or a branch,
      whether it is lightweight or annotated, and what happens on a re-finalize
      of the same task (overwrite? suffix? refuse?).
- [ ] Specifies WHEN the ref is written relative to the merge — before step 4 in
      `finalizeTask` (`server/bridza-run.js:1154`), and after the pre-finalize
      autocommit of pending worktree edits (`bridza-run.js:1108-1119`), so the
      user's uncommitted debugging edits are inside the archived tip.
- [ ] Specifies the failure mode: if the archive ref cannot be written, does
      finalize abort or proceed? Pick one and say why.
- [ ] Names the sha the ledger should hold when a run produced no commit, so
      "unreachable" and "never existed" are distinguishable.
- [ ] States plainly that this contract is LOCAL-ONLY if task branches never
      leave the machine (see the note at `server/bridza-run.js:1070-1072`) — do
      not promise durability the branch model does not provide.
