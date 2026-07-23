# Repro — Deleting/archiving a pipeline: it stays in the left nav

**Task #1:** "When I delete a Pipeline from the left navigation pane (where Inbox,
Plan and Pipelines reside), when I decide to delete or archive a pipeline, it is
still visible in the navigation menu. But it should be removed — either hidden
somewhere (an archive menu at bottom) or removed completely until added again."

## TL;DR

The user is right, but the cause is not a broken hide. It is a **missing action
where they look for it**:

1. **No "delete pipeline" exists anywhere** — no store fn, no route, no client call.
2. **The left nav pipeline rows have no archive/delete affordance** — a row is
   click-to-open only. From the nav, a user cannot remove a pipeline at all → it
   "is still visible."
3. The only way to hide a pipeline (**Archive**) is buried two screens deep, in
   the Stage-flows editor. It is not discoverable from the nav.
4. The archive backend + the nav's hide/"📦 Archived" section **already work**
   correctly — so once the buried button is found, the behavior is exactly what
   the user asked for. The defect is purely the missing/undiscoverable affordance.

## Environment

- Branch: `bridza/engineering/1when-i-delete-a-pipeline-from-the-left`
- Base commit: `3ba5c87` (feat: v0.2.0)
- App: Electron/Vite React app; left nav = `src/app/features/nav.jsx` (`Sidebar`).

## Steps to reproduce (as the user experiences it)

1. Open a project with ≥1 pipeline (e.g. "Marketing") in the left nav under
   the **Pipelines** heading.
2. In the **left navigation pane**, try to delete or archive that pipeline —
   right-click it, or look for a trash/archive/⋯ control on the pipeline row.
3. **Observed:** there is no such control. The pipeline row only responds to a
   plain click, which *opens* the pipeline. There is no way to remove or archive
   it from the nav → the pipeline stays visible. (`nav.jsx:71`)

### The one path that *does* hide a pipeline (buried, non-obvious)

1. Click the pipeline in the nav → its **Board** opens.
2. Click **⚙ Stage flow** in the Board top bar. (`board.jsx:60`)
3. In the Stage-flows top bar, click **📦 Archive**. (`flow.jsx:112`)
4. **Then** the pipeline correctly disappears from the main **Pipelines** list
   and moves into a collapsible **📦 Archived** section at the bottom of the nav.

There is **no** step that deletes a pipeline outright — archive is the only option.

## Observed vs expected

| | Observed | Expected |
|---|---|---|
| Delete a pipeline | Impossible — no delete anywhere | Removable (hidden or deleted) |
| Archive from left nav | No control on nav rows | Archive directly from the nav row |
| After archiving (buried path) | Correctly hidden → "📦 Archived" section | (matches — already works) |

## Root cause

The "remove a pipeline" action is absent from the surface where the user reaches
for it (the left-nav pipeline row), and the only equivalent action (Archive) is
buried in `Board → ⚙ Stage flow → 📦 Archive`. There is no delete capability at
all. So a user operating from the nav has no affordance and concludes the
pipeline "is still visible" and cannot be removed.

### Evidence — the hide logic itself is NOT broken

- `nav.jsx:68` — main list already filters archived out:
  `proj.pipelines.filter((p) => !p.archived)`
- `nav.jsx:80-91` — archived pipelines already render in a collapsible
  **📦 Archived** section at the bottom (exactly the "archive menu at bottom"
  the user proposed).
- `server/bridza-store.js:499-509` — `archivePipeline()` sets `def.archived` and
  commits; `readProject()` emits `archived: !!def.archived` (`:385`).
- `src/app/__tests__/bridza-store.test.js:228-238` — existing passing test
  "archive hides a pipeline (flag only — data stays) and unarchive restores it".
- `flow.jsx:94-99` — `toggleArchive()` calls the API then `onSaved()` (=`refresh`
  in `App.jsx:113`), so the nav re-renders and the pipeline vanishes immediately.

### Evidence — the missing pieces (the actual bug)

- **No delete anywhere:** grep for `deletePipeline|pipeline/delete|removePipeline`
  across `server/`, `src/`, `core/` → **no matches**.
- **No nav affordance:** `nav.jsx:71` — each pipeline row is
  `<button className="pipe" onClick={() => onPipe(p.id)}>` — no `onContextMenu`,
  no trash icon, no archive/⋯ menu. Click only opens the pipeline.
- **Archive is buried:** the sole `📦 Archive` button lives in `flow.jsx:112`,
  inside the Stage-flows editor, reached via `Board` `⚙ Stage flow` (`board.jsx:60`).

## Key files / lines

- `src/app/features/nav.jsx:68` — main-list filter (works)
- `src/app/features/nav.jsx:71` — pipeline row: **click-to-open only, no remove action** ← gap
- `src/app/features/nav.jsx:80-91` — "📦 Archived" bottom section (works)
- `src/app/features/board.jsx:60` — `⚙ Stage flow` entry point
- `src/app/features/flow.jsx:94-99, 112` — the buried `📦 Archive` button (works, but hidden)
- `server/bridza-store.js:499-509` — `archivePipeline` (works); **no delete counterpart**
- `src/app/api/client.js:29` — `archivePipeline` only; **no `deletePipeline`**

## Suggested fix direction (for the next stage)

Add a remove affordance to the left-nav pipeline row itself — e.g. a hover/⋯
menu with **Archive** (and optionally **Delete**) — so the action lives where the
user looks. The hide/"📦 Archived" plumbing already exists and can be reused as-is;
a true **Delete** would need a new `deletePipeline` store fn + `/pipeline/delete`
route + client call.
