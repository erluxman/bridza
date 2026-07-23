# The "Paste to agent" bundle

The Bridza app's **⎘ Paste to agent** button (on a task) copies a single
self-contained block to the clipboard. Pasted into any AI agent that has this
`bridza` skill, it carries everything needed to work the ticket — no app access
required. This file is the contract: the button emits exactly this shape, and
this skill consumes it.

## Bundle shape

```
# Bridza ticket #<ref> · <pipeline>/<task>

Use the "bridza" skill to solve this ticket.

Title: <short title>
Type: <feature|bug|design|subtask|…>
Pipeline: <pipeline label> (<pipeline id>)
Flow: <flow name> — Stage1 → Stage2 → …
Branch: bridza/<pipeline>/<task>
PR target (base): <base branch>

## Description
<the task description / context.md body — the intent, WHAT & WHY, acceptance>

## Stages to run (in order)
### 1. <Stage name> (<stage id>)  [gate: <acceptance gate>]
<stage system prompt, verbatim>
Outputs: <file>, <file>

### 2. <Stage name> (<stage id>)  [gate: <acceptance gate>]
<stage system prompt, verbatim>
…
```

- **Share id** = `#<ref> · <pipeline>/<task>` — stable, unique, shareable.
- Stages, prompts, and gates come from the task's flow (see `flows.md`); they are
  copied verbatim so the pasted work matches what the app's runner would do.
- `PR target (base)` is the branch to fork from and finalize into — may be `main`
  or another task's already-merged branch.

## Solving loop (what the agent does on receiving a bundle)

1. Parse the header: `ref`, `pipeline`, `task`, `type`, `flow`, `branch`, `base`.
2. Ensure the task branch `bridza/<pipeline>/<task>` exists, forked from `base`;
   check it out (or a worktree). Never commit onto `base`.
3. For each stage in order:
   a. Adopt the stage's system prompt as your role/instructions.
   b. Seed with Title + Description (and any prior stages' outputs on the branch).
   c. Produce the stage's outputs; commit them on the task branch.
   d. Verify the stage's **gate** holds before advancing. If it can't, stop and report.
   e. At the ⚖ judge stage, run the flow-fit check first (see `branching.md`):
      if mis-filed, write `flow-fit.md` and STOP instead of implementing.
4. When all gates hold, open a PR / merge the task branch into `base`.

If the bundle references a `.bridza/` folder you can read, prefer the live files
(`metadata.json`, `context.md`) over the pasted copy — they are the source of truth.
