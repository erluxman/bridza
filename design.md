# UX & Visual Design — Usage-Adaptive Toolbars

## Overview

Usage-adaptive toolbars automatically declutter action bars by moving rarely used actions into a visible **More** overflow menu, learned dynamically from per-user click counts per surface.

## Screens & Surfaces

### 1. Task Detail Action Bar (`src/app/features/task.jsx`)
- **Location**: Header area of the task detail view.
- **Default State (Warm-up)**: Displays all declared actions in declaration order. No **More** button is shown until 20 total uses are recorded for the surface.
- **Adapted State**: Displays `visible` actions, followed immediately by a **More** button showing the count of overflow items (e.g., "More (2)").
- **More Menu**: A dropdown popover positioned below the More button, listing overflow actions with their standard icons and labels. Closes on action selection, Escape key, or outside click.

### 2. Settings View (`src/app/features/settings.jsx`)
- **Location**: Settings modal/view.
- **Controls**:
  - **Adapt toolbars to my usage**: Toggle switch (default ON). When OFF, forces all actions visible and hides the More button while continuing to accumulate usage statistics in the background.
  - **Reset learned usage**: Action button that clears stored `usageStats` and restores full toolbars across all surfaces.

## States

- **Cold Start**: < 20 uses recorded. All actions render in the bar.
- **Stable / Learned**: >= 20 uses recorded. Actions below 5% share and 30 days stale move to overflow. Actions in overflow reaching 10% share return to the bar.
- **Floors & Constraints**:
  - Pinned actions are never demoted.
  - Maximum 50% of actions can be in overflow.
  - Minimum 3 actions remain visible in the bar.
- **Session Stability**: Split is computed on mount and held steady for the duration of the view lifecycle.

## Layout & Styling Rules

- Uses existing design tokens from `bridza.css` (surface colors, button radius, spacing, font sizes, focus rings).
- Flexbox horizontal alignment for action bars; absolute positioned popover for the More menu.
- Keyboard accessible via tab indexing, enter/space activation, and Escape to dismiss.

## Component Inventory

- `src/app/lib/usage-adapt.js`: Pure functions (`recordUse`, `adaptSurface`) managing thresholds, hysteresis, and floors.
- `ActionBar`: Composite component rendering visible items and the overflow More trigger.
- `MoreMenu`: Popover list container for overflow actions.
- `Settings`: Integration for feature toggle and stats reset.
