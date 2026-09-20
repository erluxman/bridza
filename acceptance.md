# Acceptance — Preview a task's branch

- [ ] A stage whose def carries `preview.cmd` starts that command in the task's own worktree when the stage run finishes successfully — no button press needed.
- [ ] The command runs with `$PORT` set to a port nothing was listening on, and the task view shows that port's URL as a clickable link once the port accepts a connection.
- [ ] Two tasks previewed at the same time get two different ports and both stay reachable; neither touches the port the user's own app runs on.
- [ ] The preview serves the **task branch's** code — a change made by the stage is visible in the browser at that URL before anything is merged.
- [ ] **⏹ Stop** kills the preview and everything it spawned (no orphaned dev server, the port is free afterwards), and the row goes back to offering **▶ Preview**.
- [ ] Pressing **▶ Preview** while one is already running for that task replaces it rather than stacking a second one.
- [ ] A preview whose command exits non-zero shows `exited`, the exit code and the last output lines, instead of sitting on `starting` forever.
- [ ] A stage with `preview.out` set whose command exits 0 shows `built` with an **Open** button that opens the produced file in the OS default app.
- [ ] The file at `preview.out` never reaches the branch: after a preview and a following stage run, `git show` of the task branch does not contain it, and the worktree stays clean of it in `git status`.
- [ ] Deleting or finalizing a task stops its preview first — no process is left running against a removed worktree.
- [ ] Restarting the Bridza server leaves no orphaned preview processes, and the task view does not claim a preview is live when it is not.
- [ ] A stage with no `preview` (or an empty `cmd`) behaves exactly as before: no button, no process, no state entry.
- [ ] `preview` is editable per stage in the flow editor (command + artifact path), survives save/reload, and travels with an exported and re-imported flow or pipeline.
- [ ] The engineering flows' code-changing stages (`build`, `fix`, `implementation`) ship with a working `preview` out of the box.
- [ ] Tests cover: free-port allocation returning an unused port; start → `live` → stop lifecycle against a stub server command in a temp repo; a non-serving command with `out` landing on `built`; the artifact being excluded from the worktree's git; `/state` exposing previews.
- [ ] The `preview` stage field is documented with the other stage fields in `docs/09-file-format.md`.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
