# Atlas lens: request flow / sequence map

## What
Add an Atlas lens that traces **one operation end to end** as a sequence
diagram: pick an API operation (e.g. `POST /api/bridza/run/stage`,
`POST /api/bridza/finalize`, `GET /api/bridza/state`) and see the ordered hops —
UI call site in `src/app/features/*` → `src/app/api/client.js` export → route
branch in `server/bridge.js` → the store/run functions it calls
(`server/bridza-store.js`, `server/bridza-run.js`, `core/domain.js`) → git
commands and files touched → what comes back (JSON vs ndjson event stream).

The trace is built statically by the scanner: an operation index maps each
`client.js` export to its route path, each route branch to the handler
functions it calls, and one call level deeper into the store/run modules. Ship
it as `GET /api/bridza/atlas/flows` returning
`{ operations: [{ id, method, path, clientFn, steps: [{ label, file, line, kind }], response: "json" | "ndjson" | "ws" }] }`.

UI: a searchable operation list on the left, the selected operation's lane
diagram on the right — one lane per participant (UI, client, server route,
store/runner, git/disk) with numbered arrows. Every step is clickable to its
source line. Streaming operations show their event kinds (`out`, `cmd`,
`commit`, `meta`, end event) on the return arrow.

## Why
The `/api/bridza/*` surface is the seam where most real questions live: "what
actually happens when I press Run", "where does the commit get made", "why did
finalize touch main". Today answering that means reading three files in
sequence and holding the order in your head. A per-operation sequence lens turns
the most common code-reading task in this repo into a click, and it reads the
truth out of the code rather than a doc that drifts.

## Acceptance criteria
- `GET /api/bridza/atlas/flows` lists every `/api/bridza/*` operation handled in
  `server/bridge.js`, each with its HTTP method, path, the `client.js` export
  that calls it (or `null` for server-only routes), and its response kind
  (`json`, `ndjson`, `ws`).
- For each operation, `steps` are in call order with file + line, covering: the
  client export, the route branch, the handler functions it invokes, and any
  git command or file write reached one level deeper.
- The lens renders the selected operation as numbered lanes; a step with no
  known participant lane falls back to a generic lane rather than being
  dropped.
- Clicking any step opens that file at that line in the editor; clicking an
  operation also sets the shared Atlas selection so the other lenses highlight
  the files involved.
- Search filters operations by path, method or client function name.
- Streaming operations (`/run/stage`, `/automate`, `/term/run`) are labelled as
  streams and show their event kinds; non-streaming ones do not.
- Operations whose handler could not be traced past the route branch are shown
  with a visible "not traced further" marker instead of an empty diagram.
- Unit tests cover the operation index against a fixture route file + client
  file: a plain JSON route, a streaming route, a route with no client caller,
  and a handler calling two store functions. No agent spawn.
