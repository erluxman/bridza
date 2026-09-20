# Repro — Commands sent to cloud (AI tools) hang indefinitely

## Summary
The AI tools (`opencode`, `claude`) are executed using `node:child_process.spawn` in `server/bridza-run.js:945`, which lacks a timeout. If the underlying AI provider (cloud) is slow or unresponsive, the process hangs, and `runStage` waits forever, leading to an unresponsive interface.

## Reproduction
1. Call `runStage` (triggered by "Run stage" in the UI).
2. The `opencode` CLI tool is spawned to communicate with the cloud AI provider.
3. If the AI provider is unresponsive, the `opencode` process hangs indefinitely.
4. `server/bridza-run.js` does not implement a timeout for this `spawn`, so the task status remains "running" in `metadata.json` and the UI stays stuck.

## Observed vs Expected behavior
* **Observed**: Task status remains "running", no error is reported, and the user interface stays unresponsive for the triggered task.
* **Expected**: The command should have a timeout (e.g., 60-120s), after which it should fail gracefully with a "timeout" error, allowing the user to retry or stop the task.

## Root cause
* `server/bridza-run.js` uses `spawn` for CLI tools without a timeout mechanism, unlike `recommendPipelines` which uses `execFileSync` with a 60s timeout.
* The lack of timeout in `runStage` causes the process to wait indefinitely if the cloud AI provider doesn't respond.
