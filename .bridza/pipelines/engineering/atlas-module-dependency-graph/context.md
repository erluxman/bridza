# Atlas lens: module dependency graph

## What
Add a second Atlas lens: the **import graph**. Extend `server/bridza-atlas.js`
with an import extractor (static `import` / `export … from` / dynamic
`import()` / `require()`) for `.js/.jsx/.ts/.tsx`, resolve specifiers to files
in the repo (extension and `index.*` resolution, tsconfig paths if present),
and classify unresolved ones as external packages. Expose it on the existing
scan endpoint as `GET /api/bridza/atlas/scan?graph=imports` returning
`{ nodes: [{ id, path, lang, loc }], edges: [{ from, to, kind }], externals: [{ name, importers }] }`.

Render it as a node-link diagram in `src/app/features/atlas.jsx`, reusing the
primitives the app already has — `CanvasNode` from `src/app/lib/canvas.jsx` for
drag/resize, `layoutNodes`/`LAYOUTS` from `src/app/lib/layout.js` for the layout
presets, and the localStorage override pattern (`useCanvasOverrides`) so manual
positions persist per repo. Nodes group by top-level area (`src/app`, `server`,
`core`, `electron`, `e2e`). Give it a depth control: collapse to directory-level
nodes or expand to file-level, and a "focus" mode that shows only a selected
node's direct importers and imports.

Also surface two things people actually ask for: **cycles** (highlighted in a
distinct colour, listed in a side panel) and **orphans** (files nobody imports).

## Why
A file map tells you where code is; it does not tell you what depends on what.
The coupling in this repo is the thing that is hard to hold in your head —
`core/domain.js`, `server/bridza-store.js` and `server/bridza-run.js` are
imported from many places, and the SPA's `features/` modules share `lib/`
helpers. Seeing that as a graph, with cycles called out, is what makes "why does
touching this break that" answerable without a grep safari.

## Acceptance criteria
- `GET /api/bridza/atlas/scan?graph=imports` returns nodes for every scanned
  source file and one edge per resolved import; the same edge is not duplicated
  when a module imports two symbols from one file.
- Specifier resolution handles relative paths with and without extension,
  directory `index.*`, and `.js` specifiers that resolve to `.ts`/`.tsx`
  sources; anything unresolved is reported under `externals`, never as a
  dangling edge.
- Dynamic `import()` and `require()` edges are included and tagged
  `kind: "dynamic"` / `kind: "require"`, rendered with a distinct edge style.
- The graph renders with the existing layout presets, nodes are draggable, and
  manual positions survive a reload (per-repo localStorage key), with a reset
  control — matching the behaviour of the task Canvas view.
- A depth toggle switches between directory-level and file-level nodes without
  a re-fetch; the current selection is preserved across the toggle where the
  node still exists.
- Selecting a node from any lens (the shared Atlas selection from
  `atlas-shell-and-file-map`) highlights it here, and "focus" mode reduces the
  graph to that node plus its direct neighbours with a count of what is hidden.
- Import cycles are detected, highlighted, and listed in a panel; clicking a
  cycle selects its members. A repo with no cycles shows an explicit "no cycles"
  state, not an empty panel.
- Files that nothing imports (excluding entrypoints declared in `package.json`,
  config files and test files) are listed as orphans.
- Unit tests cover the extractor and resolver against a fixture tree —
  relative/extensionless/index imports, dynamic import, require, unresolved
  external, a two-node cycle and a three-node cycle — plus the cycle detector
  itself. No network, no agent spawn.
