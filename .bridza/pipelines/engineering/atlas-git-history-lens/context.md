# Atlas lens: git history, churn & co-change

## What
Add an Atlas lens over the repo's **history**, built from `git log` (the app
already shells git in `server/bridza-store.js` / `server/bridza-run.js`; reuse
that plumbing, do not add a git library). New endpoint
`GET /api/bridza/atlas/history?since=&limit=` returns, for the scanned files:

- per-file churn: commits, insertions, deletions, first/last touched, authors;
- a commit timeline bucketed by day/week;
- **co-change pairs**: files that change together in the same commit, with a
  support/confidence score;
- per-directory rollups.

UI gives three linked views on one screen: a **heat overlay** (the file-map
boxes from `atlas-shell-and-file-map` tinted by churn), a **timeline scrubber**
that restricts the window and re-tints live, and a **co-change graph** where
edge weight = how often two files move together. Selecting a file shows its
commit list; each commit opens the existing diff viewer
(`src/app/features/diff.jsx` via the `/api/bridza/diff` endpoint) — no new diff
UI.

Bridza-specific touch: commits made by stage runs are tagged in their messages,
so attribute each commit to human / agent-run and let the user filter by that.

## Why
Half of "understanding a codebase" is understanding its motion: what is hot,
what is dead, what always breaks together, who touched it last. This repo's own
history is dense with agent-generated commits, which makes the question "was
this written by a person or by a run" a real one. Coupling that is invisible in
the import graph — two files with no import edge that always change together —
only shows up in co-change, and it is usually where the hidden design contract
lives.

## Acceptance criteria
- `GET /api/bridza/atlas/history` returns per-file churn (`commits`,
  `insertions`, `deletions`, `firstAt`, `lastAt`, `authors[]`), day/week commit
  buckets, directory rollups and co-change pairs with support and confidence;
  `since` and `limit` bound the walk.
- Renames are followed (`git log --follow`-equivalent behaviour) so a renamed
  file does not appear as two unrelated histories; merge commits are excluded
  from churn by default.
- The heat overlay tints the file map by churn with a legend and an explicit
  "no commits in window" state; the tint updates when the timeline window
  changes, without a full re-scan.
- The timeline scrubber narrows the window to a date range; all three views
  (heat, file list, co-change) reflect the same window.
- The co-change graph shows the top N pairs with weights, filters by minimum
  support, and clicking an edge selects both files and lists the commits they
  share.
- Selecting a file lists its commits (sha, subject, author, date, +/−); clicking
  one opens the existing diff view for that commit.
- Commits produced by Bridza stage runs are distinguishable from hand commits,
  and a filter shows human-only / agent-only / all.
- History for this repo loads in under 3s for the default window and the UI
  shows progress rather than freezing on larger windows.
- Unit tests parse fixed `git log` output fixtures (including a rename, a merge
  commit and a multi-file commit) and assert churn, buckets and co-change
  scoring; tests must not invoke git against the developer's real repo.
