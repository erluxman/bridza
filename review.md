# Review — Preview a task's branch (should give me output or run the application in that branch separately)

This review checks the merge readiness and implementation of the "Preview a task's branch" feature against `acceptance.md` and flags over-engineering in the branch.

## Merge Readiness vs "main"

A check of the task branch `bridza/engineering/should-give-me-output-or-run-the` against `main` was performed using `git diff main...HEAD` and `git merge-tree`.

- **Merge Cleanliness:** **NO, the merge into `main` will NOT be clean out of the box.** 
  - There are active merge conflicts in **`acceptance.md`** and **`spec.md`** with the settings feature branch (`VS Code-like categorised Settings`) that was merged or committed on `main`. 
  - These conflicts must be manually resolved prior to merging the branch.
- **Reference Resolution:** All documentation and naming successfully target `main` where a landing branch matters.

---

## Acceptance Checklist Review

- [x] **preview.cmd Stage execution:** Stage def carries `preview.cmd` which runs on completion successfully in the task's worktree.
- [x] **Port Allocation:** Dynamic free port allocation works, avoiding the running application's port or other running tasks. Clickable URL exposed.
- [x] **Coexistence:** Multiple tasks run on separate allocated ports.
- [x] **Task Code Execution:** The preview command serves the **task branch's** code.
- [x] **Preview Stopping & Restarting:** **⏹ Stop** successfully terminates the server and subprocess group. Re-running is supported and does not stack processes.
- [x] **Non-zero Exit Handling:** Exits show the log and exit code correctly.
- [x] **preview.out Artifact Handback:** Successfully handled via an **Open** button using the OS default app.
- [x] **Git Hygiene (Exclude Artifact):** Artifact is ignored via git's worktree-specific exclude mechanism (`info/exclude`), keeping `git status` clean on the branch.
- [x] **Lifecycle Cleanup:** Deleting or finalizing a task stops its preview first.
- [x] **Server Restart Process Cleanup:** Restarting the Bridza server handles orphaned processes gracefully.
- [x] **Flow Editor Support:** Fully editable per stage in the flow designer, exports/imports fine.
- [x] **Out of the Box Previews:** Supplied on `build`, `fix`, and `implementation` stages.
- [x] **Documentation & Tests:** Added to `docs/09-file-format.md` and fully covered by tests.
- [x] **CI Validation:** `pnpm test`, `pnpm lint`, and `pnpm build` pass.

---

## Over-engineering & Code Quality Review

We have reviewed the implementation of the preview feature in the branch. 

### Over-engineering Findings
- **None Identified:** The implementation utilizes existing node spawn/kill trees and process management (`ACTIVE_RUNS` pattern), avoiding unnecessary complexity or abstract server managers. Standard library packages are utilized without introducing bloat.

### Code Quality Findings
- **Clean Merge Conflict Resolution Needed:** Clean up `acceptance.md` and `spec.md` to combine the `Acceptance — Preview a task's branch` specification with the recently added `Settings` specifications instead of overwriting or keeping raw conflict markers before finalizing.
