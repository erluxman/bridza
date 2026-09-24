# Incremental scan cache + ignore settings

## What
Make the Atlas scan fast and controllable on repos much larger than this one.

- **Cache**: persist the scan result under `.bridza/atlas/cache.json` keyed by
  repo + scanner version. On re-open, serve the cache immediately and refresh in
  the background.
- **Incremental refresh**: recompute only files whose mtime/size changed since
  the cached entry (and their dependents in the import graph), instead of
  re-walking and re-parsing everything.
- **Ignore settings**: a per-repo `.bridza/atlas/config.json` with extra ignore
  globs, max file size, and an opt-in to include `node_modules`/vendor; editable
  from an Atlas settings panel (matching the style of
  `src/app/features/settings.jsx`).
- **Budget + progress**: a hard cap on files scanned with a visible "scan
  truncated at N files" state and a control to raise it; a progress indicator
  while a refresh runs, with the stale cache still interactive underneath.
- **Manual rescan**: a rescan control that bypasses the cache.

## Why
The first lens ships a straight walk because it is enough for an 8k-line repo.
Bridza is pointed at whatever repo the user opens, and on a large monorepo an
unbounded walk plus an import parse per file turns the Atlas from a map into a
spinner — and, worse, blocks the AI ask that depends on the scan. Caching also
removes the cold-start cost on every visit to the view, which is what decides
whether people use it daily or once.

## Acceptance criteria
- A second open of the Atlas for the same repo renders from cache with no
  full walk, and the refresh happens in the background while the view stays
  interactive.
- Changing one file and refreshing recomputes that file (and, for the import
  graph, only its dependents) — asserted by counting parse calls, not by timing.
- The cache is invalidated wholesale when the scanner version changes or the
  config changes; a corrupt or unreadable cache falls back to a full scan
  instead of erroring the view.
- Ignore globs, max file size and the vendor opt-in from
  `.bridza/atlas/config.json` are honoured by the scan and editable from the
  settings panel; saving triggers a rescan.
- The file cap is enforced with a visible truncation state naming the cap and
  the number of files skipped, and a control to raise it.
- Cache files live under `.bridza/atlas/` and are covered by the repo's ignore
  rules so a scan cache is never committed by a stage run.
- On a synthetic fixture of 10k files the initial scan reports progress and
  never blocks the UI thread for more than 100ms at a time; the cached re-open
  is under 300ms.
- Unit tests cover cache write/read/invalidate, incremental selection of changed
  files and their dependents, corrupt-cache fallback, config precedence over
  defaults, and cap enforcement.
