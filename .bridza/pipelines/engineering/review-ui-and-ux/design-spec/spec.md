# Spec — Tasks UI/UX in Bridza (#4 review-ui-and-ux)

## What

Bridza is the **control plane**, not the executor. A human uses the app to
create tasks, give them detail, file them under a pipeline + flow, and watch
work move through stages and gates. **AI agents do the actual work** — driven by
the information Bridza hands them (issue, type, pipeline, flow, stage prompts,
gates, branch). The UI's job is to make that hand-off clean and the state legible.

This spec covers the **Tasks** surface only:

1. **Create** a task — a short *title*, a longer *description*, a *flow* (what
   kind of work), and a *base branch* (fork point + PR target).
2. **Manage** a task — read its detail, copy it to an agent, watch its stages and
   gates, and finalize (merge/PR into its base branch).
3. **See the flow** — the ordered stages, their acceptance gates, and progress.

## Why

The old model stuffed everything into one giant `title`, had no way to target a
PR at anything but `main`, and no first-class way to hand a ticket to an agent.
The new model splits **title vs description**, lets a follow-on task fork/PR
against **another task's merged branch**, and gives every task a **shareable id**
and a **one-click agent bundle**. That turns Bridza from a note-taker into a
dispatcher for AI agents.

## Scope (in)

- **New Task card**: Title (short, single line), Description (multiline, the
  detail — keeps the title short), Base branch (select; default `main`, or any
  merged branch), Flow (auto-picked from the title, overridable).
- **Task detail**: header shows `#ref` + title (+ description); a **share id**
  (`#ref · pipeline/task`) and a **⎘ Paste to agent** button that copies a
  self-contained bundle (title, description, type, pipeline, flow, base, ordered
  stages with their system prompts + gates, "use the bridza skill"); a details
  card (flow, branch, PR base, ref, description); the **stage list** with each
  stage's gate and status.
- **Board**: task cards grouped by pipeline, each showing ref, title, flow,
  progress, status; a **＋ New task** entry point.
- **Flow legend**: the stage sequence for the chosen flow, with gates.

## Scope (out)

- Editing pipeline/flow definitions (separate surface).
- The agent's execution itself (that's the `bridza` skill, not the app).
- Plan board / dependency graph visuals (exist already; not under review here).

## How we'll know it works

See `acceptance.md`. In short: a user can create a well-formed task with a short
title + rich description targeting a chosen base branch, the modal never closes
by accident, the description is persisted and visible in detail, and one click
yields an agent-ready bundle carrying the correct stages, gates, and base.

## Constraints

- Terminal-hosted Electron/React app; existing dark theme + `.input`/`.btn`/
  `.field`/`Modal` components — reuse, don't reinvent.
- Files-as-DB: everything shown maps to `.bridza/pipelines/<pipeline>/<task>/`.
- No new dependencies for this surface.
