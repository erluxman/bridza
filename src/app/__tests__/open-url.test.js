// open-url.test.js — openUrl(): the server-side road the Create PR fallback
// takes when the renderer's popup was blocked. A stub opener on
// BRIDZA_URL_OPENER records the URL it was handed, so the tests assert what
// reaches the browser launcher without opening a real browser.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openUrl } from "../../../server/bridza-run.js";

const dirs = [];
let binDir, log;

beforeEach(() => {
  binDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridza-open-"));
  dirs.push(binDir);
  log = path.join(binDir, "opened.log");
  const stub = path.join(binDir, "opener");
  fs.writeFileSync(stub, `#!/bin/sh\nif [ -n "$OPENER_FAIL" ]; then echo "no browser here" >&2; exit 1; fi\nprintf '%s\\n' "$@" >> "${log}"\n`);
  fs.chmodSync(stub, 0o755);
  process.env.BRIDZA_URL_OPENER = stub;
});

afterEach(() => {
  delete process.env.BRIDZA_URL_OPENER;
  delete process.env.OPENER_FAIL;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const opened = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

describe("openUrl", () => {
  it("hands the compose URL to the browser launcher", () => {
    const url = "https://github.com/acme/widgets/compare/main...bridza/eng/t1?expand=1";
    expect(openUrl(url)).toEqual({ ok: true, url });
    expect(opened()).toEqual([url]);
  });

  it("refuses anything that is not http(s) — a renderer must not open file:// or a scheme handler", () => {
    for (const bad of ["file:///etc/passwd", "vscode://x", "javascript:alert(1)", "", null]) {
      expect(openUrl(bad)).toEqual({ ok: false, error: "refusing to open a non-http(s) URL" });
    }
    expect(opened()).toEqual([]);
  });

  it("reports a launcher that fails instead of claiming the browser opened", () => {
    process.env.OPENER_FAIL = "1";
    const r = openUrl("https://github.com/acme/widgets/compare/main...x?expand=1");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/couldn't open a browser/);
  });
});
