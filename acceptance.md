# Acceptance — Create PR button — GitHub compose link in browser

- [ ] Server resolves `https://github.com/<owner>/<repo>` correctly from both HTTPS and SSH origin remotes.
- [ ] Bridge route returns the correct pre-filled GitHub compare/PR URL (`https://github.com/<owner>/<repo>/compare/<target>...<branch>?expand=1`) for valid tasks.
- [ ] The task detail toolbar renders the **Create PR** button next to the finalize action.
- [ ] The button is disabled with an explanatory tooltip if the repository lacks a GitHub origin or if the task is finalized.
- [ ] Clicking the button opens the compare URL in the browser.
- [ ] Tests cover remote URL parsing, missing origin handling, and button states.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
