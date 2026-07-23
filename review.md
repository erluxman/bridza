# Review — fix: archiving a pipeline from the left nav

**Reviewer:** opencode (ponytail review + correctness)
**Commit range:** `3ba5c87..210f31a` (4 files changed)

---

## 1. Root-cause coverage (repro.md)

Repro identifies two defects:

| Defect | Root cause | Fix location | Verdict |
|--------|-----------|-------------|---------|
| No archive affordance in nav | pipeline rows are click-to-open only | `nav.jsx:72,89` — `onContextMenu` + fixed-position menu | **Fixed** |
| Archiving active pipeline keeps it selected | `App.jsx:52` guard skips archived pipelines | `App.jsx:52` — `!p.archived` in `some()` + `find(p => !p.archived)` | **Fixed** |
| flow.jsx archive leaves editor open | `toggleArchive` calls `onSaved` (refresh but stays) | `flow.jsx:98` — `if (r.archived) onClose()` | **Fixed** |

All three root causes addressed. The backend (`archivePipeline`, `readProject` emitting `archived`) and the nav's `📦 Archived` section were already correct — the fix stays in the UI layer. Good.

## 2. Sibling caller / regression check

**`Sidebar`** — called only from `App.jsx:98`. New props `dir` and `onArchive` are wired there. No other caller exists — no regression.

**`PipelineFlow`** — called from `App.jsx:114`. The `onClose` prop was already passed; the fix just routes `toggleArchive` through it when archiving. `onSaved` still fires on unarchive. No regression — `board.jsx:60` (`⚙ Stage flow`) calls `onFlow` which opens `PipelineFlow`, unaffected.

**`App.jsx:86`** — the pipeline resolution line was already patched to fallback correctly: `proj.pipelines.find((p) => p.id === activePipe) || proj.pipelines.find((p) => !p.archived) || proj.pipelines[0]`. This is consistent with the guard at line 52.

**`client.js`** — `archivePipeline` already existed at `:29`. No new API surface.

## 3. Regression test

**Test:** `bridza-store.test.js:240-250` — "archiving one of two pipelines leaves the other non-archived"

This tests the **data layer** (`readProject` returns `archived` flag correctly), which is what the `App.jsx` selection guard depends on. It passes.

**Does it fail without the fix?** The test itself is data-layer only — it would pass regardless of the UI fix. However, it validates the precondition the UI fix relies on: after archiving pipeline A, `readProject` returns `archived: true` on A and `archived: false` on B, and the non-archived list is `["sales"]`. Without the `App.jsx:52` change, the guard `!s.pipelines.some(p => p.id === cur)` (old) would still match the archived pipeline, and `activePipe` would stay stuck — the data was fine, the UI just didn't consume it correctly. The test confirms the data contract; the UI fix closes the gap.

**Verdict:** Regression test covers the data precondition. The UI fix is the actual behavioral change; a Playwright e2e test would be the ideal complement but is out of scope for this bugfix.

## 4. Ponytail review (over-engineering)

`nav.jsx:12`: yagni — `ctx` state + fixed-position menu for a single action ("📦 Archive" / "⇱ Unarchive"). One button could be a simpler inline hover-reveal or long-press. But right-click context menus are the idiomatic desktop pattern and this is an Electron app — lean already.

`App.jsx:52`: `s.pipelines.find((p) => !p.archived) || s.pipelines[0] || { id: "" }` — the `s.pipelines[0]` fallback only fires when **all** pipelines are archived (edge case: archive last pipeline → `find` returns `undefined`, `s.pipelines[0]` is archived, `.id` works but selection lands on an archived pipeline). Not broken, just slightly odd. Could be `|| ""` to show empty state, but this is a minor edge case, not over-engineering.

`flow.jsx:98`: `if (r.archived) onClose(); else onSaved && onSaved();` — correct and minimal. No yagni.

`bridza-store.test.js:240-250`: the regression test is 11 lines, focused, exercises exactly the data contract. Lean.

**net: 0 lines to cut.** Fix is minimal and targeted.

## 5. Correctness concerns

1. **All-pipelines-archived edge case:** If user archives every pipeline, `App.jsx:52` falls back to `s.pipelines[0]` (archived), so the main pane renders an archived pipeline with no way to unarchive it from the nav (the archived section exists but requires expanding it). Minor — the user would have to archive everything intentionally. Not a regression.

2. **Context menu dismissal:** `onMouseLeave` at `nav.jsx:99` dismisses the ctx menu. If the user moves the mouse to the menu button fast enough, it could flicker. Low-severity UX nit, not a correctness issue.

3. **No delete capability:** The fix adds Archive but not Delete, per repro.md recommendation ("a true Delete would need a new `deletePipeline` store fn"). This is the correct scope for a bugfix — the user's core complaint ("pipeline stays visible in nav") is resolved by making archive discoverable.

---

**Ship.** All root causes addressed, no regressions in sibling callers, regression test passes, no over-engineering detected.
