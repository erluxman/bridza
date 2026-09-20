# Trello / GitHub style card tags and badges

## What

Users can attach one or more tags (colored badges) to tickets (cards) on the Kanban board, similar to Trello labels or GitHub issue labels. Hovering over a card and pressing `L` opens a pop-up menu to select and toggle tags for that card. Assigned tags render as compact badges on the card.

## Why

Tickets need visual categorization (e.g. bug, feature, priority, frontend) at a glance on the board, just like in Trello or GitHub issues. Pressing `L` on hover provides a quick keyboard shortcut without requiring opening the card detail view.

## How

- Store tags per task/card in metadata / task data structure (`tags: string[]`).
- In `src/app/features/board.jsx`, when hovering over a card (`hover === t.id`) and pressing `L`, open a tag selector pop-up menu.
- Display assigned tags as badges on the Kanban card (`.kcard`).
- Provide preset labels (bug, feature, urgent, frontend, backend, docs) or tag selection toggle.

Out of scope: complex tag management settings pages, server-side global tag taxonomy CRUD, drag-and-drop tag reordering, and emoji icon pickers for tags.
