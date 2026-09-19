# Policy for tasks already finalized under the squash default

## Intent
The new strategy only protects tasks finalized after it ships. Tasks already
finalized were squashed, and their `tracking[].runs[].sha` values are already
dangling on the base branch. Decide what we do about them — including doing
nothing, said out loud.

The recoverable case is real and worth checking: `deleteBranch` defaults to
`false` (`server/bridza-store.js:888`), so a previously finalized task's
`bridza/<pipeline>/<task>` branch usually still exists locally with its per-run
commits intact. Where the branch survives, the archive ref from
[[run-ledger-reachability-contract]] can simply be planted on it after the fact.

## Acceptance Criteria
- [ ] Section "Already-finalized tasks" in `docs/11-merge-strategy.md`.
- [ ] Survey recorded: how many local `bridza/*` branches still exist versus how
      many tasks are `finalized: true`, with the command used to produce the
      number, so the decision rests on a count rather than a guess.
- [ ] A decision for each of the three populations: branch still present
      (backfillable), branch gone but sha still reachable from some other ref,
      and sha unreachable (unrecoverable).
- [ ] For the unrecoverable population, specifies what the UI/ledger shows —
      a sha that resolves to nothing must read as "archived before the policy",
      not as a broken link or a silent blank.
- [ ] If backfill is chosen, specifies it as a one-shot idempotent operation
      (re-running it must not create duplicate or moved refs) and says whether
      it runs automatically or on demand.
- [ ] Explicitly allowed outcome: "no backfill, losses are accepted" — if that
      is the call, the doc says so plainly and the UI requirement above still
      applies.
