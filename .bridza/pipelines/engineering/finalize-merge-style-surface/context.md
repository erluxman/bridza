# Specify how merge style is chosen at finalize time

## Intent
`finalizeTask` accepts `style`, the bridge forwards `b.style`
(`server/bridge.js:330`) — and the UI never sends it
(`src/app/features/task.jsx:179` posts only `pipeline`, `task`, `resolveMain`,
`mainCommitMessage`). So the parameter default at `server/bridza-run.js:1100` is
the only value production ever uses, and it is invisible to the person clicking
"Finalize → main" (`task.jsx:367`).

Specify the surface: what the user sees, what they can change, and where the
effective default comes from. This is a spec sub-task — no UI is built here.

## Acceptance Criteria
- [ ] Section "Choosing the merge style" in `docs/11-merge-strategy.md`.
- [ ] Says whether merge style is user-selectable at all. If the decision from
      [[merge-method-decision-adr]] is "one method, always", say that and specify
      that the `style` parameter is removed or pinned — do not leave a dead knob.
- [ ] If selectable: names the precedence chain (per-finalize choice → per-task
      setting → repo default → built-in default) and which layer holds the
      stored value, consistent with the file-based storage rule in
      `docs/adr/0001-file-based-storage.md`.
- [ ] Specifies what the Finalize control must state before the merge happens:
      the target branch, the method, and whether per-run commits survive it.
- [ ] Covers the existing pre-merge dialogs so the new surface composes with
      them rather than replacing them: the dirty-target resolve prompt
      (`needsResolve`, `bridza-run.js:1138-1151`) and the conflict dialog
      (`conflict: true`, `bridza-run.js:1189-1195`).
- [ ] Specifies the API contract change (if any) for `POST /finalize` in
      `server/bridge.js:330`, including what an omitted `style` means.
