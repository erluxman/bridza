# Pick a milestone when promoting from inbox and on the task page

## Intent

Slice 5 of #114 — stop the backlog from refilling. Almost every loose task on
the board is an `idea` promoted from the inbox; nothing in that flow asks
which milestone it belongs to, so every new task lands loose. Add a
milestone field in two places:

1. The inbox **Promote** modal (`nav.jsx` `PromoteModal`): a dropdown of
   existing milestones plus "＋ new milestone…" (inline name). The choice is
   sent as the `milestone` field that `createTask`/`promoteInbox` already
   accept (`{ id, title }`), so the server does the wiring — no new endpoint.
2. The **task detail** page header: a "Milestone: <name> ▾" control that
   reads the plan the page already fetches and writes through `savePlan`
   (same `assignMs` semantics as the plan board).

Default stays "— none —"; this must not add friction to quick captures.

## Acceptance Criteria

- [ ] Promote modal shows a milestone dropdown listing `plan.milestones`
      titles; choosing one → the created task key is in that milestone's
      `tasks` after promote (vitest on `promoteInbox` with `milestone`).
- [ ] "＋ new milestone…" creates the milestone in the same call (existing
      `createTask` behaviour: `{ id: "ms-<slug>", title }`), reused if the id
      already exists.
- [ ] Task page shows the current milestone (or "— none —"); changing it
      updates `plan.json` and the plan board reflects it on next load.
- [ ] Leaving the field untouched produces exactly today's behaviour (no
      milestone entry written).
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
