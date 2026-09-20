# Create PR button — GitHub compose link in browser

## What

Add a **Create PR** button to the task detail toolbar in `src/app/features/task.jsx` next to the existing `Finalize → target` action. When clicked, it opens the GitHub compare/PR compose URL in the browser:
`https://github.com/<owner>/<repo>/compare/<target>...<branch>?expand=1`

## Why

Developers need a quick way to open GitHub's pre-filled pull request creation view directly from their task context without leaving the app, bridging local task branches to remote PR collaboration.

## How

- Parse the GitHub owner and repository from `git remote get-url origin` (supporting both `https://github.com/o/r.git` and `git@github.com:o/r.git`) in `server/bridza-run.js`.
- Provide a bridge endpoint and client API (`src/app/api/client.js`) to generate the PR compose URL for a task.
- Render the **Create PR** button in `src/app/features/task.jsx`. Disable it with a tooltip if the repo has no GitHub origin or the task is finalized.
- Open the resulting URL via `window.open(url)`.

Out of scope: direct API-based PR creation via `gh` CLI, authentication flows, and non-GitHub hosting platforms.
