# Prompt history — Review

One entry per "Run stage" press (oldest first). The same text is in each
run record in metadata.json and in the stage's commit message.

## 2026-09-20T17:22:06.454Z · run 1 · opencode

Task: should give me output or run the application in that branch separately so that I can test it before I merge it.

Alright, every piece of work, if it changes the code base, should run this application in a different port than the currently running app. At least that branch should be running in a different branch so that I can take
 the test it before I can merge it. Alright, make that feature.

Every feature that changes the codebase should run that particular branch in a different port or whatever port is available so that I can test it before I merge it. If that is the case with WaveApps, if it touches other kind of applications like mobile applications or other file outputs, then files can be opened, not a problem.  That is not Wave. Basically, it should generate something as output for that particular branch, which obviously won't be committed if it's not something that is not the part of final merge because it could be intermediate APK file or something.  the output that I can test. 


And all these things should be a part of the flow itself. Maybe we need to add these fields on the flow itself. Each flow should be updated. If we need to update the different kind of flow session, we need to update them as well. But I want to test what I will see.

Merge readiness — this task's change will be merged into the branch "main" (on finalize Bridza merges this task's branch into it). Make the change READY TO BE MERGED into "main": review the task's branch against that branch (`git diff main...HEAD`, `git merge-tree`), resolve or flag conflicts with it, make sure outputs and docs name "main" (not "main") where a landing branch matters, and state plainly in your review output whether the merge into "main" will be clean. A delivered task must be merge-ready into "main", not just done.

