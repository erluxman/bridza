# Atlas lens: docs, ADRs & code links

## What
Add an Atlas lens over the repo's **written knowledge**: `docs/` (including
`docs/adr/`), the root markdown set (`README.md`, `CLAUDE.md`,
`CONTRIBUTING.md`, `DEPLOY.md`, `spec.md`, `acceptance.md`, `review.md`,
`repro.md`) and any `*.md` elsewhere in the tree.

The scanner indexes each doc's title, headings, size, last-touched date, its
outgoing markdown links, and — the point of the lens — the **code paths it
mentions** (inline-code spans and link targets that resolve to real files in the
repo). Expose as `GET /api/bridza/atlas/docs` returning
`{ docs: [{ path, title, headings, mtime, links, mentions }], orphans, brokenLinks }`.

UI: a bipartite map with docs on one side and code areas on the other, edges =
mentions; select a doc to read it rendered in a side pane with its mentioned
files clickable, select a code file to see which docs talk about it. Flag three
health signals: **broken links** (link target missing), **stale docs** (doc
older than the code it describes), and **undocumented areas** (directories no
doc mentions). ADRs get their own strip ordered by number with their status
(proposed / accepted / superseded) pulled from the file.

## Why
This repo carries a real doc set — a numbered `docs/` series plus ADRs — and
none of it is reachable from inside the app; worse, nothing tells you whether a
given doc still matches the code. Linking docs to the files they mention turns
prose into part of the map: "what has been decided about this file" becomes a
click from the file, and doc rot becomes visible instead of silent.

## Acceptance criteria
- `GET /api/bridza/atlas/docs` indexes every markdown file in the scan
  (respecting the same ignore rules) with title, heading outline, mtime,
  outgoing links and resolved code mentions.
- A mention is recorded only when the referenced path resolves to a file that
  exists in the repo; unresolvable references are not mentions and, when they
  came from a markdown link, are reported under `brokenLinks`.
- The bipartite view renders docs ↔ code-area edges; selecting a doc opens it
  rendered (headings, code blocks, lists) in a side pane, and every mentioned
  path in it is clickable to the file.
- Selecting a code file (shared Atlas selection, from any lens) lists the docs
  that mention it, or an explicit "no docs mention this file".
- Stale docs are flagged when the doc's last commit predates the last commit of
  every file it mentions, with the comparison dates shown.
- Undocumented areas lists directories with source files that no doc mentions.
- The ADR strip lists `docs/adr/*` in number order with each ADR's status
  parsed from its content; a superseded ADR links to its successor when the
  file states one.
- Unit tests cover the doc indexer against a fixture doc set: a doc with valid
  and broken links, an inline-code path mention, a doc with no mentions, and an
  ADR with `superseded by`. No agent spawn.
