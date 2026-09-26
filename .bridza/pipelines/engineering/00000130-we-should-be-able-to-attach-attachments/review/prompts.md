# Prompt history — Review

One entry per "Run stage" press (oldest first). The same text is in each
run record in metadata.json and in the stage's commit message.

## 2026-09-26T08:06:09.382Z · run 1 · opencode

Task: We should be able to attach attachments and files to a ticket…

We should be able to attach attachments and files to a ticket from Kanban with a shortcut like Urgency. So, basically when I press L, I can fix the Urgency. Maybe when I press F, I should be able to select attachments and files.

Merge readiness — this task's change will be merged into the branch "main" (on finalize Bridza merges this task's branch into it). Make the change READY TO BE MERGED into "main": review the task's branch against that branch (`git diff main...HEAD`, `git merge-tree`), resolve or flag conflicts with it, make sure outputs and docs name "main" (not "main") where a landing branch matters, and state plainly in your review output whether the merge into "main" will be clean. A delivered task must be merge-ready into "main", not just done.

