# Atlas lens: runtime container diagram (C4-style)

## What
Add an Atlas lens that shows the system as it *runs*, not as it is filed: the
browser SPA, the Vite dev middleware / static host, the Node HTTP + WebSocket
server, the Electron main process, the spawned agent CLIs (claude / opencode),
the pty sessions, git and the `.bridza/` file store on disk — with the real
channels between them (HTTP `/api/bridza/*`, the `/api/bridza/pty` WebSocket,
ndjson streams, `child_process` spawns, filesystem reads/writes).

The container set is declared once in a small committed manifest
(`docs/atlas/containers.json`) so it stays reviewable, but the **edges are
derived from the code** by the scanner, not hand-drawn: HTTP edges from the
route table in `server/bridge.js` and the call sites in
`src/app/api/client.js`, spawn edges from the tool runner in
`server/bridza-run.js`, store edges from `server/bridza-store.js` /
`server/bridza-fs.js`. A derived edge whose evidence has disappeared is shown
as **stale**; a call site that matches no declared container is shown as
**undeclared**. Both are listed in a side panel.

Each container box carries the files that implement it; clicking a box selects
it into the shared Atlas selection, and its file list is clickable through to
the file map / editor.

## Why
No one can read the four-host topology of this project out of a file tree: that
the SPA talks to one Node process, which shells out to AI CLIs, which write to
a git worktree, which the SPA then reads back as project state — that is *the*
mental model of Bridza, and it is currently only in people's heads and in a few
comment headers. Deriving the edges from code instead of drawing them by hand
is the difference between a diagram that is true in six months and a
whiteboard photo.

## Acceptance criteria
- A "Runtime" lens is available in the Atlas lens switcher and renders the
  containers from `docs/atlas/containers.json`, grouped by process boundary
  (browser / node server / electron main / external processes / disk).
- Edges are derived at scan time: every `/api/bridza/*` route handled in
  `server/bridge.js` produces a client→server edge when a matching call exists
  in `src/app/api/client.js`; the pty WebSocket, the ndjson run streams, the
  agent `spawn` calls and the git/filesystem writes each produce their own
  labelled edge kind.
- Hovering an edge shows its evidence (file + line of the route handler and of
  the call site); clicking it opens that file.
- A derived edge with no current evidence renders as **stale** and is listed;
  an API call or spawn found in code that maps to no declared container renders
  as **undeclared** and is listed. On this repo as it stands today, both lists
  are empty.
- Clicking a container selects it (shared Atlas selection) and shows its
  implementing files; each file opens in the editor.
- The manifest is data, not code: adding a container entry changes the diagram
  with no component changes, and a malformed manifest shows an inline error
  instead of crashing the view.
- Unit tests cover the edge derivation against a fixture (routes + client calls
  + a spawn), including the stale and undeclared cases, and the manifest
  validator. No agent spawn in tests.
