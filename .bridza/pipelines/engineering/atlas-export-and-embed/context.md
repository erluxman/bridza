# Export a lens as SVG / PNG / Mermaid

## What
Let the current Atlas view leave the app. An **Export** control on every lens
offers:

- **SVG** — the diagram exactly as shown (current layout, manual node positions,
  filters, zoom window), self-contained with inlined styles;
- **PNG** — the same, rasterised at 1× / 2×;
- **Mermaid / DOT text** — the graph as source (`flowchart` for node-link
  lenses, `sequenceDiagram` for the request-flow lens), so it can be pasted into
  a PR or a markdown doc that renders on GitHub;
- **Save to `docs/atlas/`** — write the export into the repo and commit it via
  the existing commit helper, so a diagram can be referenced from `README.md` or
  an ADR.

Exports carry a caption footer: repo name, source commit sha, lens name and
generated-at, so a diagram found later can be traced to the state it described.

## Why
Diagrams that only exist inside one app do not make it into PR descriptions,
ADRs or onboarding docs, which is where a system design picture does most of its
work. Mermaid text matters more than the image: it renders on GitHub, diffs as
text, and can be regenerated when the code moves. This is the slice that makes
the Atlas useful to people who are not sitting in front of it.

## Acceptance criteria
- Every lens that renders a diagram offers Export; the exported artefact matches
  what is on screen, including manual node positions, the active filters and the
  current zoom/drill level.
- SVG output opens standalone in a browser with correct fonts, colours and
  layout (no missing CSS), and has no external references.
- PNG export is offered at 1× and 2× and produces a non-empty image of the same
  bounds as the SVG.
- Mermaid export produces valid source: `flowchart` for the file map, import
  graph, runtime and docs lenses; `sequenceDiagram` for the request-flow lens.
  Node ids are sanitised so paths with `/`, `.` and `-` do not break parsing,
  and labels keep the readable path.
- Round-trip check: the exported Mermaid renders (validated in a test with the
  same parser rules) and contains one node per visible node and one edge per
  visible edge.
- "Save to repo" writes under `docs/atlas/` with a predictable filename
  (`<lens>-<shortsha>.svg|png|mmd`), commits through the existing commit helper,
  and reports the written path; the user is asked before overwriting an existing
  file.
- Each export includes the caption footer (repo, commit sha, lens,
  generated-at).
- A lens with nothing to show exports an explicit empty-state artefact rather
  than a zero-byte file.
- Unit tests cover Mermaid/DOT serialisation (id sanitisation, both diagram
  kinds, empty graph) and the filename/caption logic; no commits to the user's
  repo in tests.
