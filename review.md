# Review — Create PR button — GitHub compose link in browser

Branch `bridza/engineering/create-pr-browser-compose-link` → lands on `main`.

**Verdict: approved.** All acceptance criteria met, tests pass cleanly, code is minimal and robust, and merge into `main` is clean.

## Acceptance Check

| | Criterion | Result |
|---|---|---|
| 1 | Server resolves `https://github.com/<owner>/<repo>` from both HTTPS and SSH origin remotes (unit-tested pure helper in `server/bridza-run.js`) | ✅ |
| 2 | New bridge route/state returns GitHub repo URL, and `createPR` returns compare URL (`.../compare/<target>...<branch>?expand=1`) | ✅ |
| 3 | `src/app/api/client.js` exposes call; `task.jsx` renders **Create PR** next to `Finalize → <target>` | ✅ |
| 4 | Button disabled (with title) when task is finalized or when repo lacks GitHub origin | ✅ |
| 5 | Clicking opens correct compare URL with branch/target from real task metadata | ✅ |
| 6 | Vitest coverage using temp-repo helpers (`makeRepo`, `BRIDZA_WORKTREE_DIR`): http+ssh remotes, non-github origin → null, finalized task → disabled | ✅ |
| 7 | `pnpm test`, `pnpm lint`, `pnpm build` pass | ✅ |

## Over-Engineering Analysis

The implementation is extremely tight and focused (~35 lines total across server and UI changes).
- **No unused flexibility**: `githubRepoUrl` handles both HTTPS and SSH GitHub remote formats cleanly with a single regex, used by `repoGithubUrl`.
- **No reinvented stdlib**: Standard string matching and `git` commands (`remote get-url origin`) are used.
- **No single-caller unnecessary abstractions**: `repoGithubUrl` is used in both `bridge.js` (project state) and `bridza-run.js` (`createPR`), and unit-tested in `create-pr.test.js`.

**Verdict:** 0 over-engineering items to delete.

## Merge Readiness — into `main`

**The merge will be clean.** `git merge-tree --write-tree main HEAD` completes successfully with a clean merge tree and zero conflicts.
All outputs and documentation correctly target `main`.
