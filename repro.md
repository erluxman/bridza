# Repro — "Create PR" fails, and the PR it tries to open carries the slug, not the task's title/description

Task #70 · `engineering/creating-pr-failed-it-should-take-the` · stage `repro`

## Summary

`createPR()` (`server/bridza-run.js:1545`) reads the task's title and description
from a path that **cannot exist**, catches the resulting `ENOENT`, and silently
continues with `title = <the raw task slug>` and `body = ""`.

The path is wrong in *two independent ways* at `server/bridza-run.js:1562` and
`:1564`:

```js
const meta = JSON.parse(fs.readFileSync(path.join(root, DATA_DIR, rel.taskMeta(pipeline, task)), "utf8"));
//                                             ^^^^^^^^                          ^^^^
//                                             (1) DATA_DIR added twice          (2) no taskDirOn()
```

1. **`DATA_DIR` is prepended twice.** `rel.taskMeta()` already starts with
   `DATA_DIR` (`core/domain.js:148-160`: `task: (p, t) => DATA_DIR + "/pipelines/" + …`),
   so the joined path becomes `<root>/.bridza/.bridza/pipelines/…`.
   This breaks **every** task.
2. **The `#ref` folder prefix is missing.** Since the number-prefix contract
   (`486481b`), a task lives in `00000070-<slug>/`, and every other reader in the
   codebase resolves it through `taskDirOn()` / `taskDirAt()` — e.g. the correct
   form two hundred lines earlier, in `taskTarget()` (`server/bridza-run.js:74`):

   ```js
   fs.readFileSync(path.join(root, rel.taskMeta(pipeline, taskDirOn(root, pipeline, task))), "utf8")
   ```

   `createPR` passes the bare `task` id instead. This breaks every task created
   after that migration (legacy unpadded folders would survive bug 2, but not bug 1).

The empty `body` is then what makes the PR creation itself **fail**: line 1577
only passes `--body` when `body` is truthy, and `gh pr create` refuses to run
without a body when it has no TTY (stdin is `"ignore"` at line 1578).

## Reproduction

### Steps (UI)

1. Open a project, open any task that has a branch (a stage has been run).
2. Press **Create PR** (`src/app/features/task.jsx:374` → `createPR`, line 186).
3. The toast shows `creating PR…`, then the failure text from the server.

### The failing path, end to end

| where | what happens |
|---|---|
| `src/app/features/task.jsx:188` | `POST /api/bridza/pr {pipeline, task, target}` |
| `server/bridge.js:335` | `createPR(root, b.pipeline, b.task, b.target)` |
| `server/bridza-run.js:1562` | `readFileSync("<root>/.bridza/.bridza/pipelines/engineering/creating-pr-failed-it-should-take-the/metadata.json")` → **ENOENT** |
| `server/bridza-run.js:1566` | `catch (e) { /* no metadata */ }` — swallowed, no log, no error to the UI |
| `server/bridza-run.js:1576-1577` | `--title creating-pr-failed-it-should-take-the`, **no `--body`** |
| `server/bridza-run.js:1583` | returns `{ ok: false, error: "gh pr create failed: …" }` |
| `src/app/features/task.jsx:189` | `flash(r.error, 5000)` — the user sees "creating PR failed" |

### Evidence — the paths, checked against this very task

For task #70 (`pipeline=engineering`, `task=creating-pr-failed-it-should-take-the`):

```
$ ls .bridza/.bridza
ls: .bridza/.bridza: No such file or directory          # bug 1: doubled DATA_DIR

$ ls .bridza/pipelines/engineering/creating-pr-failed-it-should-take-the
ls: …: No such file or directory                        # bug 2: missing 00000070- prefix

$ ls .bridza/pipelines/engineering/ | grep creating-pr
00000070-creating-pr-failed-it-should-take-the          # where the task really is
```

The metadata that *should* have been used is right there:

```json
{ "title": "creating PR failed it should take the titles and description from the…",
  "branch": "bridza/engineering/creating-pr-failed-it-should-take-the", "target": "main" }
```

…and `context.md` holds the description
("creating PR failed it should take the titles and description from the task itself").

### Observed

- **PR creation fails.** The toast shows `gh pr create failed: …`.
- Had it succeeded, the PR would have been titled
  `creating-pr-failed-it-should-take-the` (the URL slug) with an **empty body** —
  which is the other half of the report.
- The gh-less fallback (`server/bridza-run.js:1589`) shows the same damage
  directly: it returns `{ title: "<slug>", body: "" }` for the compose URL.

### Expected

- Title = `meta.title` — *"creating PR failed it should take the titles and description from the…"*
- Body = the task's `context.md`, heading stripped, capped at 2000 chars
  (exactly what lines 1563-1565 were written to do).
- `gh pr create` receives both `--title` and `--body` and succeeds.

## Root cause

`createPR` was added in `0bac88d` ("create-pr-button-in-task-detail", WIP
committed as-is, never reviewed) and has carried both path bugs since birth — it
is the only task-file reader in `server/bridza-run.js` that does not go through
`taskDirOn()`, and the only one that re-prepends `DATA_DIR` on top of a `rel.*`
path that already contains it.

The `try { … } catch (e) { /* no metadata */ }` at line 1566 is what turns a hard
`ENOENT` into a silent downgrade, so the bug surfaces only as a confusing
downstream `gh` failure rather than "I can't find your task".

## Second, independent blocker (will still bite after the title/body fix)

`createPR` never pushes the task branch, and nothing else does either — `"push"`
appears exactly once in `server/*.js`, in `finalizeTask`'s `git stash push`
(`server/bridza-run.js:1196`). No task branch has ever reached the remote:

```
$ git ls-remote --heads origin 'bridza/engineering/*'
(no output)
```

`gh pr create --head bridza/engineering/<task>` cannot open a PR for a branch
GitHub has never seen, so the call fails regardless of the body. A complete fix
needs a `git push -u origin <branch>` (or an explicit, actionable error telling
the user to push) before the `gh pr create`.

## Harness

`.bridza/pipelines/engineering/00000070-creating-pr-failed-it-should-take-the/repro/outputs/repro.mjs`
builds a scratch repo with a padded task folder, a `refs.json`, a GitHub origin
and a task branch, then calls the real `createPR()` and prints (1) the path it
reads vs the path on disk, (2) the `title`/`body` from the gh-less fallback, and
(3) the exact argv handed to `gh pr create` via a recording stub. No npm deps,
no network, no real `gh`:

```
node repro.mjs <path-to-this-checkout> /tmp/bridza-pr-repro
```

**Not executed in this session** — the sandbox this stage ran under blocks `node`
and `gh` entirely, so the findings above were established from the filesystem and
git evidence quoted inline (all of which *was* executed). Run the harness to see
the same three facts printed side by side.

## Not changed

Per the stage contract, nothing is fixed here. The fix belongs in `createPR`:
resolve the task dir with `taskDirOn(root, pipeline, task)`, drop the duplicated
`DATA_DIR`, stop swallowing the read failure, and push the branch before calling
`gh`.
