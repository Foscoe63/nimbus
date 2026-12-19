"use strict";
// Workers are self-contained CommonJS scripts in electron/workers/*.cjs.
// This script syntax-checks them and mirrors them to build/workers so either extraResources source works.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const root = path.join(__dirname, "..");
const srcDir = path.join(root, "electron", "workers");
const outDir = path.join(root, "build", "workers");
fs.mkdirSync(outDir, { recursive: true });
let files = [];
try {
  files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".cjs")).sort();
} catch (e) {
  console.warn("[build-workers] cannot read " + srcDir + ": " + e.message);
  process.exit(1);
}
if (!files.length) {
  console.warn("[build-workers] no workers found in " + srcDir);
  process.exit(0);
}
let ok = 0;
for (const f of files) {
  const src = path.join(srcDir, f);
  const dst = path.join(outDir, f);
  const r = cp.spawnSync(process.execPath, ["--check", src], { encoding: "utf8" });
  if (r.status !== 0) {
    console.warn("[build-workers] " + f + " failed syntax check: " + String(r.stderr || r.stdout || "").slice(0, 500));
    process.exit(1);
  }
  fs.copyFileSync(src, dst);
  ok++;
  console.log("[build-workers] " + f + " -> build/workers/" + f);
}
for (const f of fs.readdirSync(outDir)) {
  if (f.endsWith(".cjs") && !files.includes(f)) { try { fs.unlinkSync(path.join(outDir, f)); } catch { /* ignore */ } }
}
console.log("[build-workers] done: " + ok + " worker(s) ready");
