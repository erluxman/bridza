# Rank the two merge goals: history noise vs reproducibility

## Intent
Before any merge mechanics are chosen, write down WHICH problem the merge
strategy optimises for, and how it trades off against the other. The two goals
pull in opposite directions, and picking one silently is exactly how we ended up
with `style = "squash"` as the default in `finalizeTask`
(`server/bridza-run.js:1100`) with no one having decided it.

The two goals:
- **A. Low history noise on the base branch.** Raised in #23
  (`engineering/better-merging-strategy-to-reference`) — "not having lots of
  commits but then being able to merge it easily with the reference branch,
  which is main most of the time" — and restated by the branch-only task
  `reduce-the-amount-of-commits-for-the`. One stage run can produce many
  commits; landing all of them on `main` buries human commits.
- **B. Reproducibility of what an agent acted on.** Every run in
  `metadata.json` → `tracking[<stage>].runs` records tool, prompt, exit code,
  changed files and **sha**. If the commit that sha names is unreachable, the
  ledger describes work that can no longer be checked out.

This sub-task produces the decision record's Context and Decision-drivers — the
ranking itself — not the merge mechanics. Everything downstream cites it.

## Deliverable
`docs/adr/0005-task-branch-merge-strategy.md` (new ADR, `Status: proposed`)
with Context, the two goals stated as above, and a **ranked** decision-drivers
section.

## Acceptance Criteria
- [ ] ADR file created at `docs/adr/0005-task-branch-merge-strategy.md`,
      following the shape of the existing ADRs in `docs/adr/` (esp. `0003-stage-execution-and-branch-model.md`).
- [ ] Both goals A and B are stated in their own words, each with the concrete
      evidence above (issue #23 and the `tracking[].runs.sha` ledger).
- [ ] The ADR states plainly which goal is PRIMARY and which is SECONDARY. One
      sentence, no hedging, no "both are important".
- [ ] The ADR names what the secondary goal is allowed to cost the primary one
      (e.g. "at most one merge commit per task on `main`", or "task branches may
      never be auto-deleted") — a budget a later decision can be checked against.
- [ ] The ADR records the status quo honestly: squash is today's default and it
      was never chosen, it is the parameter default nothing overrides.
- [ ] No merge mechanics (`--no-ff` / `--squash` / rebase / tags) are decided
      here — those belong to the downstream sub-tasks.
