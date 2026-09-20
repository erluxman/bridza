# Plan board validation and consistency check

Run validation on `.bridza/plan.json` to ensure there are no cyclical dependencies and that the file is well-formed, complete, and contains all necessary configurations for correct rendering.

## Acceptance Criteria
- Valid JSON schema parsed and validated.
- No dependency cycles or orphaned tasks.
- Merge readiness checks into `main` branch pass successfully.
