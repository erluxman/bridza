# Ask AI about the selected part of the diagram

## What
Make the Atlas answer questions. Click any node in any lens → an **Ask** panel
opens pre-scoped to that node → type a question → a streamed answer comes back
about *that* part of the codebase.

Server: a one-shot ask endpoint `POST /api/bridza/atlas/ask` that streams ndjson
the same way `/api/bridza/run/stage` does, reusing the existing agent runner and
tool discovery in `server/bridza-run.js` (claude / opencode, with the model
picker from `GET /api/bridza/models`) — no new provider integration, no API
keys in the app.

The value is in the **context pack** the endpoint builds from the selection
before it asks, so the agent is not left to grep from scratch:

- what the node is (file / directory / container / operation / commit) and where;
- the file's source, truncated with a stated budget (head + tail for big files);
- its direct importers and imports (from `atlas-module-dependency-graph` when
  present, skipped when not);
- its recent commits and churn (from `atlas-git-history-lens` when present);
- docs that mention it (from `atlas-docs-knowledge-lens` when present);
- the question itself, plus a system prompt that pins the agent to explaining
  this repo and citing `file:line`.

Client: `askAtlas` in `src/app/api/client.js` (stream helper already exists),
an Ask panel in `src/app/features/atlas.jsx` with agent + model pickers
mirroring `StageRunner` (`src/app/features/views.jsx`), streamed output, stop,
and a few one-click starter questions ("what is this for?", "who depends on
this?", "what would break if I changed it?", "walk me through this flow").

## Why
The intent is explicit: the diagrams alone are not the feature — being able to
point at a box and ask about it is. Diagrams answer *what* and *where*; the
questions people actually have are *why* and *what happens if*. Bridza already
owns an agent runner and streaming plumbing, so the honest scope here is
context assembly and a panel, not an AI stack.

## Acceptance criteria
- With a node selected in any lens, an Ask panel shows what the question is
  scoped to (kind + path/label) and lets the user pick agent and model; defaults
  come from the same tool discovery the stage runner uses, and an unavailable
  tool is disabled with a reason, not silently failing.
- `POST /api/bridza/atlas/ask` streams ndjson events and the panel renders
  tokens as they arrive; Stop cancels the run and kills the child process, and
  the panel returns to idle within a second.
- The context pack is assembled server-side and is inspectable from the UI
  ("show what was sent") before or after asking — no hidden prompt.
- Context respects a byte budget: large files are truncated head+tail with the
  omission marked, and the pack states which sources were included and which
  were unavailable.
- Optional enrichments degrade cleanly: with the import graph, history or docs
  lenses not yet built (or their scan failing), the ask still works with the
  sources that are available and says so.
- Answers cite `file:line` references; each citation in the rendered answer is
  clickable and opens that file at that line.
- Asking with nothing selected scopes to the repo as a whole rather than
  erroring.
- Two asks in a row do not leak processes: the previous run is ended before a
  new one starts, and no orphaned child remains after Stop (assert via the
  runner's active-run bookkeeping).
- Unit tests cover context-pack assembly (each node kind, truncation, missing
  optional sources) and the endpoint's event/stop lifecycle with an injected
  fake runner — no real agent spawn in tests.
