# Spec — Usage-adaptive toolbars: rarely used actions fold into "More"

## What

Action-bar controls that a user rarely touches stop taking up permanent space. They move into a visible **More** menu that lives in the same bar, one click away. Controls the user actually uses stay in the bar. The split is learned from that user's own click counts, not from a hardcoded list of "advanced" features, and it reverses itself: an action used repeatedly from the **More** menu comes back out into the bar.

Nothing is ever removed. Every action in a surface is always reachable from that surface — either directly or in **More**.

## Why

The action bars keep growing as features land, and every user pays the clutter cost for the whole feature set while using a small part of it. A static "advanced" split guesses wrong for everyone, because the rare action for one user is the daily action for another. Learning the split per user gives a quieter UI without hiding anything from the person who needs it.

## How

### Usage model (pure, `src/app/lib/usage-adapt.js`, unit-tested)

- `recordUse(stats, surfaceId, actionId, now)` → new stats object. Per `surfaceId`/`actionId` it keeps `count` and `lastUsedAt`. Never mutates the input.
- `adaptSurface(actions, stats, opts)` → `{ visible, overflow }`, both arrays of action ids in the order they were declared.
  - `actions` is the declared list for the surface. Each entry carries `id` and an optional `pinned` flag.
  - **Warm-up:** until the surface has `minSamples` (default 20) recorded uses, everything stays visible. A new user sees the full UI.
  - **Demote:** a non-pinned action goes to overflow when its share of that surface's uses is below `demoteShare` (default 5%) *and* it has not been used in `staleDays` (default 30).
  - **Promote:** an overflow action returns to the bar once its share reaches `promoteShare` (default 10%). The gap between the two thresholds is deliberate hysteresis, so an action near the line does not flip on every click.
  - **Floors:** `pinned` actions are never demoted; at most half of a surface's actions can be in overflow; at least `minVisible` (default 3) stay visible. When the floors bind, the least-used candidates are demoted first.
  - Deterministic: the same inputs always give the same split, and ties break on declaration order.

### UI

- Adaptation applies to declared action surfaces only. First surface: the task-detail action bar in `src/app/features/task.jsx`. `board.jsx` and `nav.jsx` keep today's markup; the module is written so another surface can opt in by declaring its actions and a `surfaceId`.
- The bar renders `visible` actions as today, followed by a **More** button when `overflow` is non-empty. The button is a labelled control (not a bare glyph) showing the overflow count, is keyboard reachable, opens a menu listing the overflow actions with their normal labels, and closes on Escape or outside click. Styling uses existing `bridza.css` tokens; no new dependency.
- **The split is computed when the surface mounts and held for as long as it stays mounted.** Controls never move under the pointer mid-interaction. Invoking an action records the use; the effect shows up next time the surface opens.
- Invoking an action from **More** records the use the same way as from the bar, which is how promotion happens.

### Persistence and control

- Stats live in the app's existing local settings (`src/app/lib/settings.js`) under a `usageStats` key, scoped per surface. They stay on the device: no counts are sent anywhere, and no server route is added.
- Settings (`src/app/features/settings.jsx`) gets a toggle **Adapt toolbars to my usage** (default on) and a **Reset learned usage** action. Off means every action renders in the bar and no **More** button appears; counts keep accruing so turning it back on is not a cold start. Reset clears `usageStats` and returns every surface to the full bar.

## Out of scope

- Reordering actions within the bar by usage, or any layout change beyond the visible/overflow split.
- Cross-device or account-level sync of usage stats.
- Adapting menus, settings panes, keyboard shortcuts, or the Kanban board.
- Time-decay weighting beyond the `staleDays` recency check.
- Any telemetry, analytics upload, or server-side aggregation.
