# Plan board: let the configured agent propose milestones for the backlog

## Intent

Slice 6 of #114 — automation for what this dissect stage did by hand.
Add a "✨ Categorize backlog" action on the plan board (topbar, enabled when
N unassigned > 0). It runs the project's configured agent tool (claude /
opencode, same selection the stages use) from the project root with a fixed
prompt: the creation guide, every unassigned task's `context.md` first
paragraph, and the current milestone list; the agent must answer with a JSON
proposal `{ assign: { "<key>": "<ms-id>" }, newMilestones: [{ id, title }] }`
— nothing else, no file writes.

The proposal is shown as a reviewable list grouped by milestone (existing +
new), each row with a checkbox; **Apply** performs ONE `savePlan` with the
checked rows, **Discard** does nothing. The agent never edits `plan.json`
itself; the app is the only writer.

## Acceptance Criteria

- [ ] Button hidden when there are 0 unassigned tasks; while running it shows
      a spinner and is disabled; a second click is a no-op.
- [ ] The run is recorded in the bridge's run ledger like a stage run (tool,
      prompt, exit code, duration) so it is visible in the terminal view.
- [ ] Proposal parsing rejects keys that are not unassigned tasks, milestone
      ids that neither exist nor appear in `newMilestones`, and non-JSON
      output (shows the raw tail of stdout as the error, worktree untouched).
- [ ] Apply writes only the checked assignments + only the new milestones
      that received ≥1 checked task, in one `savePlan`/one commit.
- [ ] Discard leaves `plan.json` byte-identical.
- [ ] vitest with the stubbed agent binary (`BRIDZA_TOOL_OVERRIDE` pattern):
      valid proposal → apply → tasks assigned; garbage output → error, plan
      unchanged.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
