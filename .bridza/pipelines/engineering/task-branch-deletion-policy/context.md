# State the task-branch deletion policy explicitly

## Intent
Answer one question in writing, with no hedge: **are task branches ever deleted
automatically?** The reachability contract in
[[run-ledger-reachability-contract]] is worth nothing if some other code path
drops the ref a minute later — `deleteTaskIn(root, { …, deleteBranch })` does
exactly that (`server/bridza-store.js:888,937`).

If the answer is yes, the spec must say plainly that post-finalize
reproducibility is out of scope for deleted tasks. It must not claim both.

## Deliverable
Section "Branch lifecycle & deletion" in `docs/11-merge-strategy.md`.

## Acceptance Criteria
- [ ] One sentence, unhedged, answering whether finalize ever deletes the task
      branch, and whether anything else does automatically.
- [ ] Enumerates every code path that can remove the ref today and says what the
      policy is for each: `deleteTaskIn`'s `deleteBranch` option
      (`server/bridza-store.js:888`), and the archive ref from the reachability
      contract.
- [ ] `deleteBranch` is classified as user-initiated or automatic, and — since
      it is reachable from the UI — states what the user must be told at that
      moment (that the run ledger's shas become unresolvable).
- [ ] If any automatic deletion is kept, the doc says in those words that
      post-finalize reproducibility is out of scope for those tasks, and the
      reachability contract is amended to carve them out — no contradiction
      between the two sections.
- [ ] States whether deletion also removes the `bridza/archive/*` ref or
      deliberately leaves it as the last trace of the work.
- [ ] Cross-checked against `docs/adr/0003-stage-execution-and-branch-model.md`
      so the branch model is described one way, not two.
