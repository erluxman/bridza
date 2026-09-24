# AI-written architecture overview & area briefs

## What
Use the ask infrastructure in the other direction: instead of the user asking,
the Atlas **pre-answers** the obvious questions.

- **Repo overview**: a "Explain this repo" action runs the agent over the scan
  summary (areas, sizes, entrypoints, containers, top-churn files, doc index)
  and writes a narrative overview — what this project is, its hosts and
  boundaries, where to start reading, the five files that matter most — into
  `docs/atlas/overview.md`, committed via the existing store commit helper.
- **Area briefs**: per top-level area (`src/app`, `server`, `core`,
  `electron`, `e2e`) a short brief cached in `.bridza/atlas/briefs/<area>.json`,
  shown inline when that area is selected in any lens, so hovering the map gives
  a sentence without asking anything.
- **Freshness**: each generated artefact records the commit sha and scan digest
  it was generated from. When the underlying files move past a threshold, the
  UI marks it stale and offers Regenerate; nothing regenerates automatically or
  on a timer.
- Generated prose is clearly labelled as AI-written with its model, date and
  source commit, and is editable by hand — a hand edit is preserved and the
  regenerate action warns before overwriting it.

## Why
The first five minutes in an unfamiliar repo are spent forming a story, and no
diagram supplies the story. An overview generated from the *scanned* structure
(rather than from a blind agent read) is both cheap and grounded, and writing it
to `docs/` means it helps people reading the repo on GitHub, not just inside the
app. Caching per area keeps the cost bounded and the UI instant; explicit
staleness is what stops it from becoming the next stale doc.

## Acceptance criteria
- "Explain this repo" streams generation and writes `docs/atlas/overview.md`
  with front matter recording model, agent, generated-at, source commit sha and
  scan digest; the file is committed through the existing commit helper, not a
  new git path.
- The overview names real areas, entrypoints and files that exist in the scan;
  every file path it cites resolves (a post-generation check flags any that do
  not, and flagged paths are listed rather than silently written).
- Selecting an area in any lens shows its cached brief immediately when present,
  or a "generate brief" affordance when not; generating one caches it under
  `.bridza/atlas/briefs/`.
- Staleness: after commits change the files an artefact was generated from
  beyond the threshold, the UI marks it stale, shows what changed since, and
  offers Regenerate. Nothing regenerates without the user asking.
- Hand edits to `docs/atlas/overview.md` are detected (content digest differs
  from the generated one) and Regenerate warns and requires confirmation before
  overwriting.
- Every AI-written block is visibly attributed (model + date + source commit) in
  the UI and in the written file.
- Generation failure (agent unavailable, non-zero exit, empty output) leaves the
  previous artefact untouched and reports the error.
- Unit tests cover artefact write/read, digest-based staleness, hand-edit
  detection, citation resolution checking and the failure path, with an injected
  fake runner; no real agent spawn and no commits to the user's repo in tests.
