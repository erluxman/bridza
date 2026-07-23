# Bridza branching logic — branches, PR target, gates, the judge stage

Four kinds of branching govern how a ticket flows. Honor all four when solving.

## 1. One branch per task, forked from its base

Each task owns exactly one git branch and one worktree:

```
bridza/<pipeline>/<task>
```

Stages are **sequential commits on this one branch** — a timeline, not a
branch-per-stage fan-out. Create the branch off the task's **base** branch if it
doesn't exist; never commit task work onto the base directly. Open the branch in
a worktree to see all of the task's files (`.bridza/…`, docs, code).

## 2. The base branch = the PR target (chosen per task)

A task records `base` in its `metadata.json`. It is BOTH:

- the branch the task branch **forks from**, and
- the branch `finalize` **merges into** (the PR target).

Default is `main` (or `master`). But a **follow-on task can target another task's
already-merged branch** instead of `main` — pick that task's base in the creation
card so its PR is created against the right branch. When solving:

- Fork `bridza/<pipeline>/<task>` from `metadata.json.base`.
- On finalize, merge / open the PR **into `base`**, not blindly into `main`.
- If `base` no longer exists, fall back to `main`/`master`.

## 3. The dependency gate network (AND / OR)

`.bridza/plan.json` `deps` is a gate network the app renders AND enforces — **a
task's stages refuse to run until its gate opens**:

```json
{ "deps": { "<pipeline>/<task>": { "all": ["<key>", …], "any": ["<key>", …] } } }
```

- `all` = **AND**: every listed task must be done (finalized) first.
- `any` = **OR**: at least one listed task must be done (alternatives).
- Keys are `<pipeline>/<task>` and may cross pipelines. Independent work has no deps.

Before running a blocked task's stages, confirm its gate is satisfied (all AND
deps finalized; at least one OR dep finalized). If not, stop — it isn't runnable
yet. `pipeDeps` similarly orders whole pipelines. Merge into plan.json, never
overwrite entries you didn't create (see `.bridza/.metadata/creation-guide.md`).

## 4. The ⚖ judge stage — flow-fit stop-or-proceed

Every flow with siblings has one stage flagged `judge: true` (the flow-fit
checkpoint — see `flows.md`; usually the implementation/build/fix stage, NOT the
first one, because by then the earlier stages' research/requirements/design are
on the branch to judge by).

When you reach the judge stage, **before implementing**, decide:

> Fit check — this task was filed under the "\<flow\>" flow. The earlier stages'
> outputs (research, requirements, design…) are in the worktree — read them, then
> judge whether this really is a single "\<flow\>" task. If it belongs in a
> different flow (e.g. it's a multi-task feature that must be broken down, not
> implemented in one go), **STOP: write `flow-fit.md`** naming the right flow and
> why — the earlier stages' work stays on this branch — and do NO implementation.
> If it fits, proceed normally.

So the judge stage branches into: **proceed** (fits → do the work) or **stop**
(mis-filed → write `flow-fit.md`, hand back for re-filing / dissection).

## Finalize

When every stage's gate holds and the task isn't blocked, finalize: squash-merge
`bridza/<pipeline>/<task>` into its `base` branch (or open a PR against `base`).
The task's `finalized` flips true; downstream tasks whose gates named this task
now open.
