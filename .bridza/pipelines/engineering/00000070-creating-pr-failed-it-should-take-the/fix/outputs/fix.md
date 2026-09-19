# Fix — "Create PR" now carries the task's title/description, and pushes the branch

Task #70 · `engineering/creating-pr-failed-it-should-take-the` · stage `fix`

## Flow fit

Stays a **Bugfix**. `repro.md` pins one function (`createPR`, `server/bridza-run.js`)
with one caller chain (`task.jsx` → `POST /api/bridza/pr` → `bridge.js:335`). Both
symptoms the report names — the wrong title/body and the failure itself — are the
same defect and its immediate consequence. Nothing here needs a spec or a
breakdown.

## Root cause

`createPR` was the only task-file reader in the codebase that resolved the task
folder by hand instead of going through the shared helper, and it got the path
wrong twice:

```js
fs.readFileSync(path.join(root, DATA_DIR, rel.taskMeta(pipeline, task)))
//                               ^^^^^^^^  rel.taskMeta already starts with DATA_DIR
//                                                                    ^^^^  bare slug,
//                                          but tasks live in "00000070-<slug>/"
```

The `ENOENT` was swallowed by `catch (e) { /* no metadata */ }`, so the PR
silently downgraded to `title = <slug>`, `body = ""`. The empty body is what made
the call *fail*: `--body` was only passed when truthy, and `gh pr create` has no
TTY to prompt on (stdin is `"ignore"`).

Separately, nothing in bridza had ever pushed a task branch, so `gh pr create
--head bridza/…` asked GitHub for a PR on a ref it has never seen.

## The change — `server/bridza-run.js`, `createPR()`

1. **Read the task through `readTaskField`** (already used by `focusedContext`)
   instead of hand-building a path. It resolves the `#ref`-padded folder via
   `taskDirAt`/`taskDirOn` and reads the branch tip first, working tree second —
   the same freshest-copy rule `taskTarget` uses. Both path bugs die at the
   shared helper rather than at this one call site.
2. **Context read moved out of the metadata `try`.** Previously an unparseable
   `metadata.json` also threw away the body; now only the title falls back.
3. **`--body` is always passed**, empty or not, so a task with no written context
   yields an empty PR body instead of a `gh` failure.
4. **`git push -u origin <branch>` before asking `gh`**, with a 120s timeout (the
   default 15s git timeout is for local plumbing, not a network round trip). A
   push failure returns `could not push <branch> to origin: <reason>` — an
   actionable error instead of the downstream GraphQL noise the user saw.

`git` was the only other reader of these paths; `grep` for `DATA_DIR, rel.`
confirms lines 1562/1564 were the sole occurrences, and `createPR` has exactly
one caller.

## Regression tests — `src/app/__tests__/bridza-run.test.js`

New `describe("createPR — title, body and the pushed branch")`, three cases:

| test | asserts |
|---|---|
| titles from metadata, bodies from context | the argv handed to `gh pr create` carries `--title <the real title>` and `--body <the real description>`, never the slug |
| pushes the task branch | the branch is absent from origin before the call and present after |
| reports the push failure | a broken push url yields `could not push …` and `gh` is never invoked |

The task folder is written the way `createTask` writes it (`00000042-demo-task/`,
plain id inside), a recording `gh` stub is prepended to `PATH`, and origin is a
local bare repo wired in as the *push* url while the fetch url stays the GitHub
one `createPR` must recognise. No network, no real `gh`.

**Verified:** all three fail against the pre-fix `createPR` (checked by reverting
the source and re-running) and pass after. Full suite: `9 files, 233 tests
passed`.

## Not changed

- `repro.mjs` from the repro stage — left as-is; the vitest cases now cover the
  same three facts inside the suite.
- The `catch` around the metadata read still falls back to the task id for a
  genuinely missing/corrupt `metadata.json`. That is a real state (a task whose
  branch predates its metadata), and a slug-titled PR beats a hard failure; the
  path bugs that made it fire on *every* task are gone.
