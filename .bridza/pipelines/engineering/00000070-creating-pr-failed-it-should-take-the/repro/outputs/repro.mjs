// Repro for task #70 — "creating PR failed it should take the titles and
// description from the task itself".
//
// Builds a scratch repo that looks exactly like a real bridza checkout (padded
// task folder, refs.json, a GitHub origin, a task branch), then calls the real
// createPR() from server/bridza-run.js and prints what it resolved.
//
//   node repro.mjs <path-to-this-checkout> [scratch-dir]
//
// No npm deps, no network: createPR only ever runs `git remote get-url` against
// the origin, and `gh` is replaced with a recording stub (or removed from PATH).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const CHECKOUT = path.resolve(process.argv[2] || process.cwd());
const SCRATCH = path.resolve(process.argv[3] || path.join(os.tmpdir(), "bridza-pr-repro"));

const PIPELINE = "engineering";
const TASK = "demo-task";
const REF = 42;
const DIR_NAME = "00000042-demo-task";            // what createTask writes on disk
const BRANCH = `bridza/${PIPELINE}/${TASK}`;
const TITLE = "Demo task title from metadata";
const BODY = "The real description that belongs in the PR body.";

const sh = (cwd, bin, args, env) =>
  execFileSync(bin, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: env || process.env });

function buildScratchRepo() {
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  fs.mkdirSync(SCRATCH, { recursive: true });

  sh(SCRATCH, "git", ["init", "-q", "-b", "main"]);
  sh(SCRATCH, "git", ["config", "user.email", "repro@local"]);
  sh(SCRATCH, "git", ["config", "user.name", "repro"]);
  // createPR insists on a GitHub origin; it is never contacted by this script.
  sh(SCRATCH, "git", ["remote", "add", "origin", "git@github.com:acme/demo.git"]);

  const taskDir = path.join(SCRATCH, ".bridza", "pipelines", PIPELINE, DIR_NAME);
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, "metadata.json"), JSON.stringify({
    v: 1, id: TASK, pipeline: PIPELINE, title: TITLE, ref: REF,
    branch: BRANCH, target: "main", stages: ["repro", "fix"],
  }, null, 2) + "\n");
  fs.writeFileSync(path.join(taskDir, "context.md"), `# ${TITLE}\n\n${BODY}\n`);
  fs.writeFileSync(path.join(SCRATCH, ".bridza", "refs.json"),
    JSON.stringify({ v: 1, next: REF + 1, refs: { [`${PIPELINE}/${TASK}`]: REF } }, null, 2) + "\n");
  fs.writeFileSync(path.join(SCRATCH, "README.md"), "scratch\n");

  sh(SCRATCH, "git", ["add", "-A"]);
  sh(SCRATCH, "git", ["commit", "-q", "-m", "seed"]);
  sh(SCRATCH, "git", ["branch", BRANCH]);       // the task branch createPR needs
}

// A `gh` that records its argv and fails the way an unpushed head branch does,
// so we can see BOTH the args bridza builds and how the failure reaches the UI.
function makeGhStub(logFile) {
  const binDir = path.join(SCRATCH, ".stub-bin");
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, "gh"), `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
case "$2" in
  view)   echo "no pull requests found" >&2; exit 1 ;;
  create) echo "pull request create failed: GraphQL: Head sha can't be blank, Base sha can't be blank, No commits between main and ${BRANCH}, Head ref must be a branch (createPullRequest)" >&2; exit 1 ;;
esac
exit 1
`, { mode: 0o755 });
  return binDir;
}

function line(s) { console.log("\n" + s + "\n" + "-".repeat(s.length)); }

buildScratchRepo();

const { createPR } = await import(path.join(CHECKOUT, "server", "bridza-run.js"));
const { rel, DATA_DIR } = await import(path.join(CHECKOUT, "core", "domain.js"));

line("1. WHERE createPR LOOKS vs WHERE THE TASK ACTUALLY IS");
// The exact expression from server/bridza-run.js:1562.
const looksAt = path.join(SCRATCH, DATA_DIR, rel.taskMeta(PIPELINE, TASK));
const actual = path.join(SCRATCH, rel.taskMeta(PIPELINE, DIR_NAME));
console.log("createPR reads :", path.relative(SCRATCH, looksAt), "  exists:", fs.existsSync(looksAt));
console.log("on disk        :", path.relative(SCRATCH, actual), "  exists:", fs.existsSync(actual));

line("2. gh ABSENT → the browser-compose fallback, which returns title + body");
const noGh = { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };   // no gh here
const bare = createPRWithEnv(noGh);
console.log("title :", JSON.stringify(bare.title), "  <- expected:", JSON.stringify(TITLE));
console.log("body  :", JSON.stringify(bare.body), "  <- expected:", JSON.stringify(BODY));

line("3. gh PRESENT (recording stub) → the args bridza hands to `gh pr create`");
const logFile = path.join(SCRATCH, "gh-calls.log");
const withGh = { ...process.env, PATH: makeGhStub(logFile) + ":/usr/bin:/bin" };
const ghRes = createPRWithEnv(withGh);
console.log(fs.readFileSync(logFile, "utf8").trim());
console.log("\nresult to the UI:", JSON.stringify(ghRes));

function createPRWithEnv(env) {
  const saved = process.env.PATH;
  process.env.PATH = env.PATH;
  try { return createPR(SCRATCH, PIPELINE, TASK, "main"); }
  finally { process.env.PATH = saved; }
}

line("SCRATCH REPO KEPT AT");
console.log(SCRATCH);
