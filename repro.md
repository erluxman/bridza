# Repro — the in-app terminal dies whenever you look away from it

Task #71 · `engineering/display-terminal-despite-not-being-in` · stage `repro`

> Reported: *"when we press on terminal it should pop out a terminal in that
> particular directory instead of showing it as a react component because it
> does not persist when i make it away from it"*

## Summary

The PTY's lifetime is bound 1:1 to a WebSocket, and that WebSocket is created
inside a React `useEffect` in a component that is **conditionally mounted**.
So every navigation away from the terminal view unmounts `TermDrawer`, the
effect cleanup closes the socket (`src/app/features/term.jsx:76`), and the
server's `ws.on("close")` handler kills the shell
(`server/bridge.js:149`). Nothing owns a shell session above the component:
there is no session registry, no reattach, no retained scrollback.

Coming back therefore does not "restore" the terminal — it **spawns a brand new
login shell**: empty scrollback, cwd back at the worktree root, and whatever was
running (a dev server, a REPL, `claude`, a long build) is gone.

## Reproduction

### Steps (UI) — task terminal

1. Open a project → open any task → click **⌨ Terminal**
   (`src/app/features/task.jsx:354`). A shell in the task worktree appears.
2. Type something that leaves visible state, e.g.
   `cd src/app && echo marker-71 && sleep 600`.
3. Click **Stages** (or Inspector / Canvas / Chat) in the same segmented control
   — `setTaskView` sets `showTerm = false` (`src/app/features/task.jsx:72`).
4. Click **⌨ Terminal** again.

**Observed:** a fresh prompt. No `marker-71` in the scrollback, cwd is the
worktree root again (not `src/app`), and `sleep 600` is not running — the shell
that owned it was killed on step 3, not backgrounded.
**Expected (user's ask):** the shell keeps running in that directory while you
are elsewhere, and you come back to it exactly as you left it — ideally as a
real OS terminal window at that path, which survives the app's view state
entirely.

### The same bug on four other paths

| # | Action | Why it unmounts | File |
|---|---|---|---|
| 1 | Task terminal → any other task view | `setTaskView` forces `setShowTerm(false)` | `src/app/features/task.jsx:72`, mount at `:385` |
| 2 | Task terminal → **← back** to the board | `App` renders `Board` instead of `TaskDetail`, unmounting the whole subtree | `src/app/App.jsx:115-119` |
| 3 | Task terminal → open another task / Inbox / Plan from the sidebar | `TaskDetail` stays mounted but `task` prop changes → effect deps `[dir, pipeline, task]` change → cleanup runs | `src/app/features/term.jsx:77`, `src/app/App.jsx:99-103` |
| 4 | Board terminal → open any task | `Board` unmounts; `termOpen` state is local to it | `src/app/features/board.jsx:55`, `:133` |
| 5 | Reload / restart the app | no persistence at all | — |

Path 1 is the reported one: you cannot glance at the stage list without losing
the shell. The ✕ button already documents the intended semantics for an
*explicit* close — `title="Close (kills the shell)"`
(`src/app/features/term.jsx:85`) — the bug is that **navigation is treated the
same as an explicit close**.

### Not executed

No runtime run in this session: `node_modules` is not installed in this
worktree, `pnpm install` needs approval and the session is non-interactive, and
the sandbox blocks reading the main checkout's `node_modules`, so neither the
Playwright flow (`e2e/ux-views.spec.js:264`) nor a WebSocket harness against
`handleUpgrade` could be run here. The trace below is read off the source and is
unambiguous: one code path, no branches, no session store anywhere in
`server/` or `src/`.

## Observed vs expected

| After navigating away and back | Observed | Expected |
|---|---|---|
| Shell process | killed (`p.kill()`) | still alive |
| Long-running command (`sleep`, dev server, `claude`) | killed with the shell | still running |
| Scrollback | empty | intact |
| cwd | reset to worktree root | wherever you `cd`'d |
| Shell env / history / running REPL | gone | preserved |
| Reopen cost | full `zsh -l` login-shell startup each time | instant reattach |

## Root cause

### 1 — the PTY is owned by the socket, and the socket by a `useEffect`

`server/bridge.js:116-152` — the whole session lives inside one
`wss.handleUpgrade` callback:

```js
p = ptyMod.spawn(shell, args, { …, cwd, env: { …process.env, PWD: cwd } });   // :137
…
ws.on("close", () => { try { p.kill(); } catch (e) { /* already gone */ } });  // :149
```

The spawned `p` is a closure-local; it is never registered anywhere. There is no
map from `(dir, pipeline, task)` → live PTY, so a second connection for the same
worktree can only ever mean "spawn another shell", and a dropped connection can
only ever mean "kill this one". The bridge's own header states the design
intent: *"The bridge is stateless"* (`server/bridge.js:7`) — true for the HTTP
endpoints, but a PTY **is** state, and it was given the stateless treatment.

`src/app/features/term.jsx:18-77` is the mirror image on the client: the
`Terminal`, the `WebSocket` and the `ResizeObserver` are all created in one
effect whose cleanup tears all three down, with deps `[dir, pipeline, task]`.

### 2 — `TermDrawer` is conditionally mounted, so React unmounts it on every view switch

`{showTerm ? <TermDrawer …/> : …}` (`src/app/features/task.jsx:385-388`) and
`{termOpen && <TermDrawer …/>}` (`src/app/features/board.jsx:133`). Both flags
are plain `useState` in components that themselves unmount on navigation
(`src/app/App.jsx:115-119`), so neither the flag nor the socket can outlive a
click elsewhere. Combined with cause 1, *unmount → ws.close → SIGKILL on your
shell*.

### 3 — nothing preserves the terminal's contents either

Even if the process survived, the UI would still come back blank: the `xterm`
instance is disposed on unmount (`term.dispose()`, `src/app/features/term.jsx:76`)
and there is no scrollback buffer server-side and no serialize/restore addon
(`@xterm/addon-serialize` is not a dependency — `package.json`). The server
streams `{t:"out"}` frames straight to whoever is connected and keeps no history.

**The codebase already solved this exact problem once, for run logs.**
`src/app/lib/autolog.js:1-5` keeps the task run log in a module-level `Map`
keyed `pipeline/task` precisely because *"Component state dies when TaskDetail
unmounts (navigate back to the board), but the background runner keeps going"*.
The terminal is the same shape of state and got none of that treatment.

## Blast radius for the fix stage

- `server/bridge.js:107-152` — the only PTY owner; needs a keyed session
  registry (spawn-or-reattach), detach-on-close instead of kill, an explicit
  kill path for the ✕ button, and a bounded replay buffer. Both hosts
  (`server/bridza-fs.js` dev plugin and `electron/main.js`) go through this one
  function, so a fix here covers browser dev and the packaged app.
- `src/app/features/term.jsx` — reconnect to an existing session id, replay
  buffer on attach, stop treating unmount as "close".
- `src/app/features/task.jsx:67,72,385` and `src/app/features/board.jsx:55,133`
  — keep the drawer mounted (hidden) or lift the session above the view switch.
- The user's stated preference is an **OS terminal popped out at that
  directory** (`open -a Terminal <worktree>` style, alongside the existing
  "Open in VS Code" → `openWorktree`, `server/bridza-run.js:288`). That is a
  separate, much smaller change and sidesteps persistence entirely; whether it
  replaces or complements the embedded shell is a fix-stage decision.
- Regression coverage: `e2e/ux-views.spec.js:264` only asserts `.term-hd` is
  visible — it would pass today. A test that switches views and asserts the
  marker text survives is what pins this.
