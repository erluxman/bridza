# Bridza — On-disk format (`.bridza/`)

The contract for the repo bridge and the store. Decisions:
[ADR-0001](adr/0001-file-based-storage.md) (file-based),
[ADR-0002](adr/0002-github-client-no-auth.md) (local client, no auth),
[ADR-0004](adr/0004-bridza-task-timeline-model.md) (the task-timeline model).

A **project** is any repo that has (or gets) a `.bridza/`. The product code
lives next to it; `.bridza/` holds the pipelines, tasks, and their outputs.

```
<repo>/                                # the project (a monorepo)
  lib/ ios/ android/ …                 # product code
  .bridza/
    .metadata/
      metadata.json                    # business-level config
      company-principles.md            # NL global context, injected into prompts
      universal-rules.md
    pipelines/
      .metadata/
        metadata.json                  # config shared by all pipelines
      <pipeline>/                      # e.g. marketing — replaces the old "type"
        .metadata/
          metadata.json                # stage-flow, constraints, workingDir
        <task>/                        # e.g. task-506 — a leaf, NO .metadata
          metadata.json                # hard config + ALL tracking
          context.md                   # NL intent for the whole task
          attachments/                 # files the user attached (board: hover + A)
          <stage>/                     # e.g. stage-1-research
            context.md                 # NL intent for this stage
            outputs/                    # the ONLY content files
```

Rules that apply everywhere:
- **Every directory's config file is `metadata.json`** (program-read, strict).
- **Natural language is `.md`** (`context.md`, principles, rules) — readable,
  diffable, agents read it directly.
- **Content is `outputs/`** — nothing else writes content files.
- Unknown JSON keys are preserved on rewrite (hand-edits and agent-added
  metadata survive). Missing keys get engine defaults.
- On-disk pipeline/task/stage dir names are slugged `[A-Za-z0-9_-]`; the id in
  `metadata.json` is authoritative.

## Git model (summary; full detail in ADR-0004)

One branch + one worktree per task: `bridza/<pipeline>/<task>`. Each stage run
appends a **prompt** commit then a **result** commit (a timeline; re-runs
append). Worktrees live outside the repo, optionally sparse to `workingDir`, so
tasks run/build in parallel and the user's checkout is never touched. Finalize
merges the task branch into main (`squash | rebase | merge`).

## Business config — `.bridza/.metadata/metadata.json`

```jsonc
{
  "v": 1,
  "name": "YellowQ",
  "merge": "squash",                 // finalize style: squash | rebase | merge
  "defaults": { "tool": "claude" }   // fallbacks for pipelines/tasks
}
```

`company-principles.md` / `universal-rules.md` are free prose, prepended to the
system prompt for every stage in the project.

## Pipeline config — `.bridza/pipelines/<p>/.metadata/metadata.json`

The stage-flow definition. **System prompts live here, once**, read by every
task's stage by id (no per-task duplication).

```jsonc
{
  "v": 1,
  "id": "marketing",
  "label": "Marketing",
  "workingDir": "Marketing",          // a subdir, or "." for the whole repo
                                       //   → drives the task worktree's sparse checkout
  "stages": [
    {
      "id": "research",
      "name": "Research",
      "tool": "claude",               // default CLI tool for this stage
      "systemPrompt": "You are a research agent. …",
      "outputs": [{ "name": "brief.md", "note": "crisp problem framing" }],
      "shell": [],                    // build/check gates run after the tool
      "gate": "reviewed"
    }
    // … planning, spec, …
  ],
  "constraints": {}                   // optional per-pipeline rules
}
```

`pipelines/.metadata/metadata.json` holds defaults shared by all pipelines
(same shape, partial).

## Task — `.bridza/pipelines/<p>/<task>/metadata.json`

Hard config **and** all tracking. This file is itself versioned in the task
branch timeline, so every run updates it.

```jsonc
{
  "v": 1,
  "id": "task-506",
  "pipeline": "marketing",
  "title": "Q3 launch microsite",
  "type": "campaign",
  "outputMode": "docs",
  "branch": "bridza/marketing/task-506",
  "stages": ["research", "planning", "spec"],   // the chosen stage set
  // the agent (and model) PICKED per stage — saved when the user picks it and
  // kept in step by every run, so the stage runs on it from any window, a
  // background run, or auto-advance. "" model = the tool's own default.
  "routing": { "research": { "tool": "claude", "model": "opus" } },
  "status": "in-progress",                       // in-progress | done
  "finalized": false,
  "tracking": {
    "research": {
      "status": "done",                          // idle | running | done | failed
      "seconds": 512,
      "runs": [
        {
          "tool": "claude", "model": null,
          "prompt": "do research on …",
          "startedAt": "2026-06-20T…", "finishedAt": "2026-06-20T…",
          "status": "done", "exit": 0,
          "promptCommit": "a1b2c3…"              // result commit = the branch tip
        }
      ]
    }
  }
}
```

`context.md` (task) and `<stage>/context.md` are free prose — the human-authored
intent. Nothing program-read lives in them.

## `<stage>/outputs/`

The stage's content files (what the tool produced). On a fresh stage an empty
`outputs/` is materialised with a `.gitkeep`. Diffs/reviews are against the task
branch timeline, not a per-stage branch.

## `<task>/attachments/`

Files the user attached to the task from the board (hover a card, press **A**).
Written to the task branch in one commit per upload
(`bridza: attach <n> file(s) · <pipeline>/<task>`). Names are slugged
`[A-Za-z0-9_-]` (extension kept); a taken name gets `-1`, `-2`, … before the
extension. Every stage prompt gets an `## Attachments` block listing their
repo-relative paths; the block is omitted when there are none.

## Board state — `.bridza/refs.json`

Task state the *board* owns, kept at the repo root on the base branch (not in a
task's `metadata.json`, which lives on a `bridza/*` branch tip that is never
pushed and so cannot cross machines).

```json
{
  "next": 105,
  "refs":     { "engineering/ship-it": 104 },
  "deleted":  ["engineering/old-task"],
  "taskFlags": {
    "engineering/ship-it": { "archived": { "on": true, "at": "2026-09-24T10:00:00.000Z", "reason": "manual" } },
    "engineering/ship-it-2": { "archived": { "on": true, "at": "2026-09-24T10:05:00.000Z", "reason": "duplicate", "of": "engineering/ship-it" } }
  },
  "tags":     { "billing": { "name": "billing", "color": "violet" } },
  "taskTags": { "engineering/ship-it": ["billing", "regression"] }
}
```

- `taskFlags` — `<pipeline>/<task>` → named flags. Each flag is a record, never
  a bare boolean: `on` (the state), `at` (ISO time it was last set, `null` when
  unknown), `reason` (`manual` — set in the app; `duplicate` — with `of`, the
  key it duplicates; `agent` — set by an agent run, `by` names that task;
  `legacy` — migrated from the old map, origin unknown). Explicit
  `on: false` is kept so an unarchive outranks a stale `archived: true` in a
  task's own `metadata.json`. New per-task flags go here beside `archived`.
  The pre-`taskFlags` shape `"archived": { "<key>": true }` is still read and
  rewritten into `taskFlags` on the next save.
- `tags` — the board-wide tag registry. Key is the slug (`safeRef` of the typed
  name); `name` keeps the typed casing for display; `color` is a palette name
  (`violet indigo blue emerald amber rose cyan orange`), never a hex value, so
  chips theme in light and dark.
- `taskTags` — `<pipeline>/<task>` → the slugs assigned to it. An empty set
  removes the key. Deleting a task drops its entry; registry entries are never
  auto-pruned.
- Both default to `{}`: a `refs.json` predating tags reads as "no tags", and a
  slug with no registry entry is dropped from the projection rather than
  rendered.

## Project enumeration & state

- **Projects** are a recents list (folders the user has opened), the same model
  as the old open-folder recents — persisted client-side, not in any one repo.
- A task's heavy `outputs/` live only on its branch until finalize. A
  lightweight stub (`metadata.json` + `context.md`) is committed on the shared
  branch at create-time so the sidebar lists the task; live in-progress state is
  read from the task branch tip (`git show <branch>:…/metadata.json`).

## Versioning & compatibility

- `metadata.json.v` versions each level; migrations run on open.
- The app starts empty — no project open → welcome screen (open a directory /
  recents). A folder with no `.bridza/` gets the pipeline picker; only chosen
  pipelines are written, nothing else in the folder is touched.
- Corrupt file → that file is skipped with a console warning + UI toast, never a
  crash; the raw file is left untouched on disk.
