import { execSync } from "node:child_process";
import * as store from "../server/bridza-store.js";

const root = process.argv[2];
execSync("git init -q && git config user.email a@b.c && git config user.name x", { cwd: root });

store.createPipeline(root, { id: "marketing", label: "Marketing", flows: [{ id: "f", name: "F", stages: [{ id: "s1", name: "S1", outputs: [{ name: "o.md" }] }] }] });
store.createPipeline(root, { id: "eng", label: "Engineering", flows: [{ id: "g", name: "G", stages: [{ id: "s2", name: "S2", outputs: [{ name: "o.md" }] }] }] });

const before = store.readProject(root).pipelines.map((p) => [p.id, p.archived]);
console.log("BEFORE archived-flags:", JSON.stringify(before));

const r = store.archivePipeline(root, { id: "marketing", archived: true });
console.log("archivePipeline() ->", JSON.stringify(r));

const after = store.readProject(root).pipelines.map((p) => [p.id, p.archived]);
console.log("AFTER  archived-flags:", JSON.stringify(after));
console.log("NAV main list  (filter !archived):", JSON.stringify(after.filter((p) => !p[1]).map((p) => p[0])));
console.log("NAV archived section:", JSON.stringify(after.filter((p) => p[1]).map((p) => p[0])));
