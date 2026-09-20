# Preview a task's branch — run it on its own port, or hand back the file it built

## What

A stage can declare a **preview**: one shell command that makes that stage's work testable.

```json
{ "id": "build", "name": "Build", "preview": { "cmd": "pnpm dev --port $PORT", "out": "" } }
```

When a stage carrying a `preview` finishes successfully, Bridza runs `cmd` in **that task's worktree** with `$PORT` set to a port nothing is listening on, and tracks the process. The task view shows the preview's state: `starting`, then `live` with a clickable `http://localhost:<port>` and a **Stop** button once something accepts a connection on that port — or, for a command that produces a file instead of serving (`out` set, e.g. an APK), `built` with an **Open** button. Anything the command writes at `out` is excluded from git in that worktree, so a preview artifact can never ride into the branch. The same button restarts a preview on demand; one preview per task at a time.

Every starter flow whose stage changes the codebase gets a `preview` (engineering `build`, `fix`, `implementation`), and the flow editor exposes `cmd` / `out` per stage like `shell` and `outputs` today.

## Why

A task's change is only reviewable as a diff right now. The worktree that holds it is a real checkout (`<repo>.bridza-tasks/<pipeline>/<task>`, `server/bridza-run.js:148-161`) and it is already isolated per task — but nothing ever starts it, so the only ways to try the change before merging are to open the worktree in an editor (`openWorktree`) and run it by hand, or to merge and find out. The user wants to click the branch, use it, then decide.

Isolation is the reason a port has to be allocated rather than fixed: the user's own app is already on the project's default port, and several tasks run in parallel. And not every deliverable is a server — a stage may produce an APK, a PDF, a `prototype.html`. One field pair covers both: run the thing, or hand back the file the run produced.

Artifacts must stay off the branch: a stage's result commit is `git add -A` in the worktree (`server/bridza-run.js:828`), so an untracked `app.apk` left behind by a preview would be committed by the next stage run.

## How

**Stage field.** `preview: { cmd, out }` on the stage def in `core/domain.js`, alongside `shell` / `outputs`. `cmd` empty or absent = the stage has no preview and nothing changes for it. `out` is a worktree-relative path, optional. Flows and pipelines export/import the whole stage object (`core/domain.js:331`, `:345`), so previews travel with them without touching the file formats.

**Runner** (`server/bridza-run.js`, next to the live-run registry at `:472-492`):

- `startPreview(root, pipeline, task, stage)` — resolves the stage's `preview`, `ensureTaskWorktree`s, picks a free port (`net.createServer().listen(0)`, read `address().port`, close), appends `out` to the worktree's exclude file (path from `git rev-parse --git-path info/exclude`, so the per-worktree file is hit, never the repo's `.gitignore`), then `spawn("sh", ["-c", cmd], { cwd: worktree, env: { ...process.env, PORT: port }, detached: true })` — same shape and same process-group kill as `termRun` (`:1025-1051`), so the dev server's children die with it. A preview already running for that task is stopped first.
- The entry lives in a `PREVIEWS` map keyed `pipeline/task`: `{ pipeline, task, stage, port, url, status, exit, startedAt, log }` — `log` is the last 20 output lines, kept for the failure case. `status` is `starting` until either a TCP connect to `port` succeeds (→ `live`, `url` = the first `http(s)://…` the command printed, else `http://localhost:<port>`) or the process exits (→ `built` when it exited 0 and `out` exists, else `exited`).
- `stopPreview(pipeline, task)` kills the group and drops the entry; `listPreviews()` returns the entries. Previews are stopped before `removeTaskWorktree` (task delete, finalize) and on server exit, so no process outlives the checkout it runs in.

**Auto-start.** `runStage`'s success path starts the preview for the stage that just completed, when that stage declares one — the user asked for "run it, don't ask me". A failed or stopped run starts nothing.

**Bridge + client.** `POST /api/bridza/preview/start` and `POST /api/bridza/preview/stop` in `server/bridge.js`, `api.startPreview` / `api.stopPreview` in `src/app/api/client.js`. `GET /api/bridza/state` carries `previews: listPreviews()` next to the existing `running:` key (`server/bridge.js:174`), so the task view learns the state from the poll it already does. `POST /api/bridza/reveal` accepts a file path as well as a folder (today `resolveDir` rejects anything that is not a directory, `server/bridge.js:31-39`) — that is the **Open** button for `out`.

**UI.** In the stage card in `src/app/features/task.jsx` (by the `outputs:` line, `:827`), stages with `preview.cmd` get a row: **▶ Preview** when nothing is running, and once it is, the status tag plus `http://localhost:<port>` as a real link (`target="_blank"` — Electron routes it to the browser, `electron/main.js:85`), an **Open** button when the status is `built`, and **⏹ Stop**. `exited` shows the exit code and the kept log lines. The stage editor in `src/app/features/flow.jsx` gets two inputs, `preview cmd` and `artifact`, next to the shell checks.

Out of scope: more than one preview per task, previews for stages that never ran, restarting a preview when the branch changes underneath it, health checks beyond "the port accepts a connection", tunnels or non-localhost URLs, embedding the preview in the app, and launching emulators or installing the artifact on a device.
