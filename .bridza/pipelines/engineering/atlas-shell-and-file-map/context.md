# Atlas shell + file map lens

## What
Add a new top-level destination — **Atlas** — next to `🗺 Plan` in the sidebar
(`src/app/features/nav.jsx`, wired in `src/app/App.jsx` the same way `planActive`
/ `onPlan` is), and ship its first working lens: a **file map** of the opened
repo.

Server side, add `server/bridza-atlas.js` with a repo scan and expose it as
`GET /api/bridza/atlas/scan` in `server/bridge.js` (+ `getAtlas` in
`src/app/api/client.js`). The scan walks the project's working dir, honours
`.gitignore` and skips `node_modules`/`dist`/binaries, and returns a flat
inventory: `{ path, dir, name, ext, lang, bytes, loc, mtime }` plus directory
rollups.

The lens itself lives in `src/app/features/atlas.jsx`: a nested treemap where
box area = LOC, colour = language, hover = full path + size, click = select the
node (selection is shared state so later lenses and the AI panel can read it),
double-click = open the file via the existing `openEditor`/file endpoints. A
breadcrumb lets the user zoom into a directory and back out.

This slice is the Atlas skeleton: one destination, one scan API, one lens, one
selection model. Every other Atlas sub-task plugs into these seams.

## Why
The repo is ~8k lines spread across four hosts (SPA in `src/`, HTTP+pty server
in `server/`, Electron in `electron/`, shared domain in `core/`), and nothing in
the app shows that shape. A newcomer — human or agent — has to grep. A file map
answers "what is big, what is where, what language" in one screen and gives the
rest of the Atlas a place to live. It is deliberately the smallest lens that is
useful on its own: it needs no parsing, only a directory walk.

## Acceptance criteria
- Given a project folder is open, when the user clicks **Atlas** in the sidebar,
  the Atlas view renders and the sidebar entry shows as active; clicking Plan or
  a pipeline leaves Atlas and returns to the previous behaviour unchanged.
- `GET /api/bridza/atlas/scan` returns `{ files: [...], dirs: [...], totals: { files, loc, bytes } }`
  for the request's project dir; ignored paths (`.gitignore` entries,
  `node_modules`, `dist`, lockfiles, binaries) are absent from `files`.
- LOC is counted for text files only; binaries report `loc: 0` and are sized by
  bytes.
- The treemap renders one box per file nested under its directory, area
  proportional to LOC, coloured by language, with a legend; the 5 largest files
  are readable without zooming on a 1280px-wide window.
- Clicking a box selects it (visible selection ring) and exposes the selection —
  `{ kind: "file" | "dir", path }` — through the Atlas view's shared selection
  state; clicking empty canvas clears it.
- Double-clicking a file box opens that file in the user's editor via the
  existing open/file API — no new file-open mechanism is introduced.
- Breadcrumb zoom: clicking a directory box drills in, the breadcrumb shows the
  path, clicking a crumb zooms back out.
- A scan of this repo completes in under 2s and the view stays interactive
  (no blocking spinner over the whole window) while it loads.
- Unit tests in `src/app/__tests__/` cover the scan (ignore rules, LOC counting,
  directory rollups) against a temp fixture tree, and the treemap's
  area/selection logic; they run under the existing `pnpm test` and spawn no
  agent and no real repo scan of the user's machine.
