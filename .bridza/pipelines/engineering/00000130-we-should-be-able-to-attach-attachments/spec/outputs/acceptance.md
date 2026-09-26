# Acceptance — #130 Attach files to a ticket

- [ ] Hovering a non-finalized card and pressing `A` (or `a`) opens the OS file
      picker; multiple files can be selected.
- [ ] Pressing `A` while focus is in an input/textarea/select does nothing.
- [ ] Pressing `A` on a finalized card does nothing.
- [ ] L (tags) and F (flow) shortcuts behave exactly as before.
- [ ] Hover hint reads `press L to tag · A to attach` (plus `· F for flow` when
      the pipeline has ≥2 flows).
- [ ] After picking files, each exists byte-identical at
      `<task>/attachments/<name>` on the task branch, in one new commit.
- [ ] Attaching a file whose name already exists stores it as `<name>-1.<ext>`;
      the original is untouched.
- [ ] Cancelling the picker changes nothing (no commit, no request).
- [ ] Card shows `📎 <n>` with the correct count after the upload; no badge
      when a task has no attachments.
- [ ] Running a stage on that task: the prompt contains an `## Attachments`
      block listing every attachment path; no block when there are none.
- [ ] `docs/09-file-format.md` documents `<task>/attachments/`.
- [ ] Tests: unit test for the bridge write (collision suffix + commit) and
      for the prompt block; board test for the `A` shortcut. `npm test` green.
