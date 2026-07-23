# Design — Tasks UI/UX in Bridza (#4 review-ui-and-ux)

Reviews the current implementation of the Tasks surface, then specifies the
target UX. The interactive prototype is `prototype.html` (open it directly).

---

## 1. Current-state review (what exists today)

Traced through `src/app/features/{board,onboarding,task}.jsx`, `src/app/ui.jsx`,
`src/app/lib/format.js`, and the `.bridza/` store.

**Works well**
- Board → New Task modal → Task detail loop is clear and fast.
- Flow auto-pick from the title (`recommendFlow`) is a nice touch — the user
  states intent, the system proposes the process.
- Task detail already exposes stages, branch, and a per-task worktree.
- The new **⎘ Paste to agent** button + `pasteBundle` cleanly package a ticket.

**Findings (fixed in this review's sibling work / to honor in the design)**
- **F1 (fixed).** The modal closed on any backdrop click, so selecting text in
  the Description and releasing outside dismissed the card and lost input.
  → Modals must close ONLY on Cancel or a successful Create.
- **F2 (fixed).** `description`/`base` were saved but not surfaced by
  `readProject`, so the detail view never showed the description.
  → The read model must carry every field the detail view renders.
- **F3 (fixed).** "Create PR against" read as jargon.
  → Label it **Base branch**, with helper text "forked from & PR'd against".
- **F4.** The header `<h1>` renders the full title; legacy tasks are paragraphs.
  → Title is now short by construction; clamp the header to one line + tooltip.
- **F5.** The share id and stage gates are present but visually quiet.
  → Promote the share id to a copyable chip; show each stage's gate inline.

## 2. Screens

1. **Board** (`pipeline` selected) — task cards grouped under the active pipeline.
2. **New Task** (modal over Board) — the creation card.
3. **Task detail** — one task: header, hand-off, details, stages, flow legend.

(Pipelines list, plan board, and settings exist but are out of scope here.)

## 3. Layout rules

- **Shell**: fixed left rail (pipelines, ~240px) + fluid main column. Dark theme,
  tokens from `bridza.css` (`--bg`, `--bg-1..3`, `--line`, `--txt`, `--accent`).
- **Board**: responsive card grid, min card 280px. Card = ref chip + title (1
  line, clamped) + flow pill + progress bar + status. Whole card is the click
  target to open detail.
- **Modal**: centered, max 520px, backdrop dims but is **inert** (no
  click-to-close). Fields stack: Title → Description → Base branch → Flow →
  live flow-preview line. Footer: Cancel (ghost) / Create (primary).
- **Task detail**: sticky header row (`← pipeline`, `#ref title`, actions:
  ⎘ Paste to agent, Open in VS Code). Below: two-column — left = stage list,
  right = details card (share id chip, flow, branch, PR base, description).

## 4. States

- **Title**: empty (placeholder) / typed. Drives flow auto-pick until the flow
  select is touched.
- **Flow select**: hidden when a pipeline has one flow; else auto-picked (badge
  "auto-picked — change if wrong") / user-touched.
- **Base branch**: default option marked "(default)"; loading (branches fetch) /
  ready / empty (no repo → hidden).
- **Modal**: open / submitting / error (inline flash) — never auto-dismiss.
- **Stage**: pending (hollow) / running (pulsing) / done (check) / gated
  (shows the gate text as the bar to clear).
- **Paste**: idle / copied (toast "copied #ref · pipeline/task") / clipboard
  blocked (fallback toast).

## 5. Component inventory

| Component | Role | Reuse |
|---|---|---|
| `Rail` | pipeline switcher | existing nav |
| `BoardGrid` / `TaskCard` | task list + card | `board.jsx` |
| `Modal` | shell for New Task | `ui.jsx` (now inert backdrop) |
| `Field` | label + control | `ui.jsx` |
| `FlowPreview` | "Stage → Stage → Stage" line | derived from flow |
| `ShareIdChip` | `#ref · pipeline/task`, click-to-copy | new, tiny |
| `PasteToAgentBtn` | copies `pasteBundle` | `task.jsx` |
| `StageRow` | name + gate + status + **both prompts** (user prompt highlighted, default **system prompt greyed** so the full picture is visible) | `task.jsx` |
| `Kv` | key/value in details card | `task.jsx` |

## 6. Interaction flow (the loop this design serves)

```
Board ──＋New task──▶ Modal(title, description, base, flow) ──Create──▶ Task detail
  ▲                                                                        │
  └──────────────────────── finalize (merge/PR into base) ◀── ⎘ Paste to agent ──▶ AI agent runs stages
```

The human never executes; they specify and dispatch. The **⎘ Paste to agent**
bundle is the contract boundary — everything an agent needs, nothing it doesn't.

## 7. Acceptance mapping

A1–A2 → New Task fields + FlowPreview. A3 → Base branch select. A4 → inert
backdrop. A5–A6 → persisted + detail description/PR-base. A7–A8 → ShareIdChip +
PasteToAgentBtn. A9–A10 → StageRow gates + progress/finalize target. All are
exercised in `prototype.html`.
