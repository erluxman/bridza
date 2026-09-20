# Acceptance — Create PR button — GitHub compose link in browser

- [x] Server resolves `https://github.com/<owner>/<repo>` correctly from both HTTPS and SSH origin remotes.
- [x] Bridge route returns the correct pre-filled GitHub compare/PR URL (`https://github.com/<owner>/<repo>/compare/<target>...<branch>?expand=1`) for valid tasks.
- [x] The task detail toolbar renders the **Create PR** button next to the finalize action.
- [x] The button is disabled with an explanatory tooltip if the repository lacks a GitHub origin or if the task is finalized.
- [x] Clicking the button opens the compare URL in the browser.
- [x] Tests cover remote URL parsing, missing origin handling, and button states.
- [x] `pnpm test`, `pnpm lint`, `pnpm build` pass.
