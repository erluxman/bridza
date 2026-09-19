# Review: Create PR button in task detail

## Merge Status
**CLEAN MERGE** — `git merge-tree` shows no conflicts in the implementation files. However, there are merge conflict markers left in `acceptance.md` and `spec.md` that need cleanup.

## Acceptance Criteria Check

| # | Criterion | Status | Notes |
|---|-----------|--------|-------|
| 1 | Button renders beside Finalize | ✅ PASS | `task.jsx:374` |
| 2 | gh available → direct PR create | ✅ PASS | `bridza-run.js:1519-1524` |
| 3 | gh available → no browser compare | ✅ PASS | Uses `gh pr create` directly |
| 4 | gh NOT installed → browser compare URL | ✅ PASS | `bridza-run.js:1531-1533` |
| 5 | Existing PR → no duplicate | ✅ PASS | `bridza-run.js:1514-1517` |
| 6 | No origin → readable error | ✅ PASS | `bridza-run.js:1501` |
| 7 | Button state matches gh discovery | ❌ FAIL | Button always enabled — no gh check on client |
| 8 | Unit tests cover both branches | ❌ FAIL | No tests for createPR |
| 10 | pnpm test/lint/build pass | ✅ PASS | All three commands succeed |

## Issues

### Critical: Merge Conflict Markers in Source Files
`acceptance.md` and `spec.md` contain unresolved merge conflict markers (<<<<<<< .our / ======= / >>>>>>> .their) that must be removed before merge.

### Critical: Missing Unit Tests
`src/app/__tests__/task-auto.test.jsx` has no tests for:
- gh present → direct create path
- gh absent → compare URL path
- already-has-PR case
- button renders beside Finalize

### Medium: Button Doesn't Reflect gh Availability
The Create PR button at `task.jsx:374` is always enabled. Per acceptance criteria #7, the button state should reflect whether `gh` is available (reusing the existing tool-discovery pattern). Currently:
- Server knows if gh is available (`toolAvailable("gh")`)
- Client doesn't query this
- Button should be disabled or show different feedback when gh unavailable

### Minor: No gh Auth Status Check
The code checks if `gh` is on PATH but doesn't verify authentication (`gh auth status`). If gh exists but user isn't logged in, the `gh pr create` fails with a generic error rather than a helpful "not logged in" message.

### Minor: Branch Push Before PR
If the task branch hasn't been pushed to origin, `gh pr create` may fail. The spec mentions pushing first, but implementation doesn't include this.

## Over-Engineering Flag

The implementation is appropriately scoped. No abstractions with single callers or reinvented stdlib.

## Required Fixes Before Merge

1. Remove merge conflict markers from `acceptance.md` and `spec.md`
2. Add unit tests for createPR functionality (both gh paths, existing PR, button placement)
3. Either disable button when gh unavailable OR update acceptance criteria to remove this requirement
4. Consider adding auth status check for better error messages