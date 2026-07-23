---
name: bridza
description: Solve a bridza ticket/task end-to-end by following its pipeline's flow — the ordered stages, system prompts, acceptance gates, and git branching already defined for that work. Use when handed a bridza task bundle (a "Paste to agent" block, a task's share id like `#12 · engineering/fix-login`, or a `.bridza/pipelines/<pipeline>/<task>/` folder) and asked to work the ticket, run a stage, plan/dissect a feature, or open its PR.
---

# Bridza — work a ticket through its pipeline

Bridza turns a project into **pipelines → flows → stages**, with every task
living on its own git branch. This skill lets an AI agent take one ticket and
drive it through the exact stages, prompts, gates, and branching the app already
defines — so the agent's work matches what the Bridza app would run.

## The model in one picture

```
project (a git repo + a .bridza/ folder)
└─ pipeline        a business category (Engineering, Marketing…)  → .bridza/pipelines/<pipeline>/
   └─ flow         an ordered stage sequence sized to the work (Full SDLC, Bugfix, UI design, Dissect…)
      └─ stage     one agent run: a system prompt → outputs → an acceptance gate
   └─ task         ONE ticket. Belongs to exactly one flow. Lives on branch bridza/<pipeline>/<task>.
```

**The `.bridza/` folder IS the database** — everything is files, versioned in
git. A task is `.bridza/pipelines/<pipeline>/<task>/`:

| File | What it holds |
|---|---|
| `metadata.json` | task config + tracking: `id`, `pipeline`, `title` (short), `description`, `type`, `flow`, `base` (PR-target branch), `branch`, `stages`, `ref`, `status`, `finalized` |
| `context.md` | the intent — `# <title>` then the description / WHAT & WHY / acceptance criteria. The prompt seed for every stage. |
| `<stage>/context.md` | per-stage intent, `<stage>/outputs/` its produced files, `<stage>/prompts.md` every prompt ever run |

Global context injected into every stage prompt:
`.bridza/.metadata/company-principles.md` and `.metadata/universal-rules.md`.

## How to solve a ticket

You are given: an **issue** (title + description), a **type** (feature/bug/design/…),
a **pipeline**, and a **flow**. That fully determines the stages to run.

1. **Read the ticket.** Get `title`, `description`/`context.md`, `type`,
   `pipeline`, `flow`, and `base` (the branch the PR targets — default `main`).
2. **Get on the branch.** Work on `bridza/<pipeline>/<task>`, forked from `base`.
   Create it off `base` if it doesn't exist. All work commits here, never on `base`.
3. **Run the flow's stages in order** (see `flows.md`). For each stage: apply its
   **system prompt** as your instructions, seed with the task/stage context, write
   its **outputs**, and only advance once its **gate** holds. Each stage reads the
   previous stages' artifacts from the worktree — so requirements precede design
   precedes code.
4. **Honor branching** (see `branching.md`): dependency gates (a task's stages
   refuse to run until upstream tasks finish), and the ⚖ **judge** stage — if the
   ticket is mis-filed or is really a multi-task feature, STOP and write
   `flow-fit.md` naming the right flow instead of implementing.
5. **Finalize.** When every stage's gate holds, open a PR / merge the task branch
   into its `base` branch (not always `main` — a follow-on task may target another
   task's already-merged branch).

## Reference files (read on demand)

- **`flows.md`** — the full stage library: every pipeline → flow → stage with its
  verbatim system prompt, outputs, and gate. Generated from `core/domain.js` (run
  `node .claude/skills/bridza/generate-flows.mjs` to refresh). This is the source
  of the exact prompts to apply per stage.
- **`branching.md`** — the git + gate logic: one-branch-per-task, base/PR-target
  branch selection, the AND/OR dependency network, finalize/merge, and the ⚖ judge
  stage's stop-or-proceed decision.
- **`paste-format.md`** — the exact "Paste to agent" bundle the app's button emits
  and this skill consumes: what fields it carries and the solving loop to run.

## Creating / planning work (planning & dissect stages)

To create tasks, milestones, or dependencies, follow
`.bridza/.metadata/creation-guide.md` exactly: create
`.bridza/pipelines/<pipeline>/<task>/metadata.json` + `context.md`, and wire
`deps`/`est`/`milestones` into `.bridza/plan.json`. A planning stage is done only
when its output is on the plan board — docs alone don't count.
