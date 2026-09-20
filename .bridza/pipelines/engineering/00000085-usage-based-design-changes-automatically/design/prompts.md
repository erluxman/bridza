# Prompt history — Design

One entry per "Run stage" press (oldest first). The same text is in each
run record in metadata.json and in the stage's commit message.

## 2026-09-20T10:06:58.257Z · run 1 · opencode

Task: Usage based design changes automatically.

A smart way to find out which features are not being used by users and maybe hide them to make the UI simpler for them but they should still be able to find that feature from that same window where it's hidden. So if the users are not using certain feature that much
 it should be hidden so that the UI will be simpler but in the same screen in a drop down or some hidden feature not hidden but obvious place where they can find but it is not always cluttering the UI that much of noise. So yeah I want that feature in the app but that feature should be learned based on the
 statistics and usage behavior of the user rather than just hard coded logics.

Fit check — this task was filed under the "UI design" flow. The earlier stages' outputs (research, requirements, design…) are in the worktree — read them, then judge whether this really is a single "UI design" task. The pipeline's other flows: "Full product SDLC" (Vision → Requirements → Design & Architecture → Sprint Planning → Implementation → Testing → Review & Release); "Feature" (Spec → Build → Review); "Bugfix" (Reproduce → Fix → Review); "Feature dissection" (Dissect). If it belongs in a different flow (e.g. it's a multi-task feature that must be broken down, not implemented in one go), STOP: write flow-fit.md naming the right flow and why — the earlier stages' work stays on this branch — and do NO implementation. If it fits, proceed normally.

Merge readiness — this task's change will be merged into the branch "main" (on finalize Bridza merges this task's branch into it). Make the change READY TO BE MERGED into "main": review the task's branch against that branch (`git diff main...HEAD`, `git merge-tree`), resolve or flag conflicts with it, make sure outputs and docs name "main" (not "main") where a landing branch matters, and state plainly in your review output whether the merge into "main" will be clean. A delivered task must be merge-ready into "main", not just done.

