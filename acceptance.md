# Acceptance — Create PR button in task detail

- [ ] A "Create PR" button renders in the task detail topbar, directly alongside the "Finalize → <target>" button.
- [ ] With `gh` available and a configured `origin` remote, clicking it creates a real pull request on GitHub for head=the task's branch, base=the task's target, title=task title, body=the task brief — and opens/shows the resulting PR URL.
- [ ] With `gh` available, clicking the button does not open the browser's compare page (the PR is created directly).
- [ ] With `gh` NOT installed, clicking it opens the browser to the `github.com/<owner>/<repo>/compare/<target>...<branch>` new-PR page with title and body pre-filled from the task.
- [ ] If the task's branch already has a PR for the given base, no duplicate is created — the existing PR's URL is returned/opened.
- [ ] With no `origin` remote configured, clicking it flashes a readable error and creates nothing (no crash).
- [ ] The button state matches the app's existing tool-discovery feedback for `gh` (no hardcoded assumption that it exists).
- [ ] Unit tests cover both branches (gh present → direct create; gh absent → compare URL) including the already-has-PR case; component test asserts the button renders beside Finalize.
- [ ] `pnpm test`, `pnpm lint`, and `pnpm build` all pass.