// Stubs the e2e dev server runs with, so the Create PR paths are deterministic
// on any machine: a `gh` that is installed but NOT logged in (the fallback the
// button must survive), and a stand-in for the platform browser launcher that
// records the URL it was handed instead of opening anything.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const STUB_BIN = path.join(os.tmpdir(), "bridza-e2e-bin");
export const OPENER = path.join(STUB_BIN, "bridza-open");
export const OPENED_LOG = path.join(os.tmpdir(), "bridza-e2e-opened.log");

// Written at config load (before the dev server is spawned with STUB_BIN on PATH).
export function writeStubs() {
  fs.mkdirSync(STUB_BIN, { recursive: true });
  const gh = path.join(STUB_BIN, "gh");
  fs.writeFileSync(gh, '#!/bin/sh\necho "You are not logged into any GitHub hosts." >&2\nexit 1\n');
  fs.writeFileSync(OPENER, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${OPENED_LOG}"\n`);
  fs.chmodSync(gh, 0o755);
  fs.chmodSync(OPENER, 0o755);
  fs.rmSync(OPENED_LOG, { force: true });
  return { STUB_BIN, OPENER, OPENED_LOG };
}

export const openedUrls = () =>
  (fs.existsSync(OPENED_LOG) ? fs.readFileSync(OPENED_LOG, "utf8").split("\n").filter(Boolean) : []);

// `which gh` must find the stub, not a real gh installed on the machine.
export const ghIsStub = () => {
  try { return execFileSync("which", ["gh"], { encoding: "utf8", env: { ...process.env, PATH: `${STUB_BIN}:${process.env.PATH}` } }).trim() === path.join(STUB_BIN, "gh"); }
  catch (e) { return false; }
};
