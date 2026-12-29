# Lean task history — one file, one commit, full record

1. Git answers *what shipped*; `task.json` answers *how*. Nothing else about process is committed.
2. A task is exactly one committed file: `.bridza/pipelines/<pipeline>/<task>/task.json` plus the change in actual file of work like code or documentation. if the output will be markdown or documentation,then they need to be generated but it wont be a part of only that task, it shall be contributed to the whole project. No `context.md`, `README.md`, `prompts.md`, `.gitkeep`, no `spec.md`/`review.md` at repo root.
3. `task.json` reads top-down like a brief: `title`, `intent`, `summary`, `status` first; then `config` (flow, stages, routing); then `timeline`. Key order is enforced by the writer.
4. `timeline` = `initial` (whole document at creation) → `events[]` → `final` (whole document now). The writer refuses to save unless `initial` + all patches replays to `final`.
5. One event per action, human or agent: `at`, `actor {kind, tool, model}`, `action` (task.created, field.edited, stage.picked, run.started, run.finished, run.failed, review.addressed, merge.prepared, task.finalized…), `stage`, `prompt`, `reply`, `exit`, `seconds`.
6. Each event carries a `patch` (RFC 6902) with **only the fields that action changed** — never the whole document. A no-op action still records an event with an empty patch.
7. Stage outputs (spec, acceptance, review, repro, fix…) live in the producing event's `outputs[]` and are rendered in the UI; text ≤ 64 KB inline, larger or binary → gitignored `.bridza/.cache/outputs/…` with path + sha256.
8. Agent logs go to `.bridza/.cache/logs/`, never into `task.json`; the event keeps only `reply` and `exit`.
9. Code-changing events record `files[]` (path, status, ±lines) and a `codePatch` ref to the action's full diff in gitignored `.bridza/.cache/patches/<ref>/<event>.patch`, so the UI can rebuild the tree at any step.
10. The task branch `bridza/<pipeline>/<task>` is **one commit, forever**: created with the initial `task.json`, then `git commit --amend` after every action. `git rev-list --count target..branch` is always 1.
11. Commit **subject** = task title; it changes only on an explicit rename, which is itself an event.
12. Commit **body** = running summary, rewritten on every amend from `task.json`: a lead paragraph (what the task does), a "Done so far" list per stage with tool + time, a `Status: n/m stages` line, and `Bridza-Task: #<ref>` + `Co-Authored-By` trailers.
13. Bridza writes the list, status and trailers deterministically; the task's routed agent rewrites the lead paragraph only when a stage completes, not on timer ticks or field edits.
14. The body is stored verbatim as `summary` in `task.json`; file and commit never disagree.
15. Pushing an amended branch uses `--force-with-lease`; Bridza refuses to amend if the remote tip is not the sha it last pushed.
16. **Prepare for merge**: rebase the single commit onto the target tip, let the agent give the lead paragraph a reviewer-facing final pass, record `merge.prepared`, amend, mark `status.state = ready`. Re-runnable.
17. **Finalize**: `merge --ff-only` into the target. The target gains exactly one commit per feature; no merge commits, no squash, no archive tags, nothing to rewrite.
18. Base-branch bookkeeping costs zero commits: inbox stays local until promote, promote creates the task-branch commit, `refs.json` is updated inside that commit, plan edits batch into one `bridza: plan` commit on save. Fallback if cross-machine refs demand it: one one-line "created" commit.
19. Backtracking: `git show` = the feature; `git show -s` = the story in one screen; `timeline.initial`/`final` = both ends; `events[n].patch`/`outputs`/`prompt` = any step; `.cache/patches` replay = code at any step; a missing cache file is reported, never hidden.
20. Migration is one commit: `migrate-task-json.mjs` (in this task folder) builds `task.json` from today's `metadata.json` + `context.md` + `prompts.md` + `tracking.runs`, moves logs to `.cache`, deletes the old files; existing `main` history is not rewritten.
