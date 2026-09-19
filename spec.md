# Create PR button in task detail

## What

The task detail screen (`src/app/features/task.jsx`) gets a "Create PR" button next to the existing Finalize/merge button in the topbar. Clicking it opens a pull request for the task's branch:

- If the GitHub CLI (`gh`) is available on the machine, the PR is created directly for the task's branch against its target branch, and the resulting PR URL is opened/shown.
- If `gh` is not available, the button opens the browser to a GitHub page pre-filled to create that PR (the compare/new-PR URL for head=task branch, base=target).

## Why

The only end-of-task action today is the local merge (`Finalize → main`). But the actual review/collaboration path for a repo is a pull request on GitHub. Without this, the user must drop to a terminal and run `gh pr create` by hand, or reconstruct `github.com/<owner>/<repo>/compare/...` manually — both easy to get wrong. One button next to the merge covers both cases: direct creation when the CLI is installed, and the right browser page otherwise.

## How

- Render a "Create PR" button in the task detail topbar, immediately beside the Finalize button, using the task's target branch as the PR base and `task.branch` as the head.
- Detect `gh` the same way the app detects other CLI tools — `toolAvailable("gh")` in `server/bridza-run.js`, already surfaced through `GET /api/bridza/tools`.
- Add a bridge endpoint (e.g. `POST /api/bridza/pr`) that:
  - resolves the repo's `origin` remote (owner/repo for the URL, and for direct creation);
  - with `gh` present: runs `gh pr create --base <target> --head <task.branch> --title <task title> --body <task brief>`, returning the PR URL;
  - without `gh`: returns the `github.com/<owner>/<repo>/compare/<target>...<task.branch>` new-PR URL with `title`/`body` pre-filled from the task.
- The client opens the returned URL in the OS browser (the app's existing external-link behavior; `shell.openExternal` in Electron).
- If the task already has a PR for its branch (from `gh pr view`), no duplicate is created — return the existing PR URL.
- No remote configured → readable error flash, nothing created.

Out of scope: PR review/merge from inside the app, draft PRs, choosing a base in the UI beyond the task's target, support for non-GitHub remotes beyond the git link fallback.

## How we'll know it works

- `gh` installed on a repo with a remote: click Create PR → a real PR appears on GitHub for the task branch → the link opens/returns.
- `gh` absent: click Create PR → browser opens the compare page for that exact branch/target, title and body pre-filled.