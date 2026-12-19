"use strict";
// Compile Swift helpers at build time so users don't need Xcode Command Line Tools.
// Missing swiftc only warns: runtime falls back to on-demand compilation.
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const root = path.join(__dirname, "..");
const outDir = path.join(root, "build", "helpers");
fs.mkdirSync(outDir, { recursive: true });
const bt = String.fromCharCode(96);
function read(rel) { return fs.readFileSync(path.join(root, rel), "utf8"); }
function extractRaw(rel, name) {
  const src = read(rel);
  const marker = "const " + name + " = String.raw" + bt;
  const a = src.indexOf(marker);
  if (a < 0) throw new Error("raw literal not found: " + rel + " " + name);
  const start = a + marker.length;
  const end = src.indexOf(bt, start);
  if (end < 0) throw new Error("unterminated raw literal: " + rel + " " + name);
  return src.slice(start, end);
}
function extractTemplate(rel, name) {
  const src = read(rel);
  const marker = "const " + name + " = " + bt;
  const a = src.indexOf(marker);
  if (a < 0) throw new Error("template not found: " + rel + " " + name);
  const start = a + marker.length;
  const end = src.indexOf(bt, start);
  if (end < 0) throw new Error("unterminated template: " + rel + " " + name);
  const inner = src.slice(start, end);
  return new Function("return " + bt + inner + bt)();
}
function extractStringExpr(rel, name) {
  const src = read(rel);
  const marker = "const " + name + " = ";
  const a = src.indexOf(marker);
  if (a < 0) throw new Error("string not found: " + rel + " " + name);
  const start = a + marker.length;
  const end = src.indexOf("\n", start);
  const expr = src.slice(start, end < 0 ? undefined : end).trim().replace(/;$/, "");
  return new Function("return (" + expr + ")")();
}
const jobs = [];
function add(name, swift, opts) {
  jobs.push({ name, swift, opts: opts || {} });
}
try {
  add("nimbus-input", extractRaw("electron/agent/computerSwift.ts", "SWIFT_SOURCE"));
  add("nimbus-hotkeys", extractRaw("electron/services/globalInput.ts", "SWIFT_SOURCE"));
  add("nimbus-pdf", extractRaw("electron/agent/docExtract.ts", "PDF_SWIFT"));
  add("nimbus-ocr", extractTemplate("electron/services/watchRecord.ts", "OCR_SWIFT"));
  add("nimbus-ax", extractTemplate("electron/agent/axSwift.ts", "AX_SWIFT"));
  add("nimbus-spotlight", extractStringExpr("electron/services/spotlight.ts", "SPOTLIGHT_SWIFT"));
  add("nimbus-speech", extractRaw("electron/services/voice.ts", "SPEECH_SWIFT"), { plist: extractRaw("electron/services/voice.ts", "SPEECH_PLIST") });
  add("nimbus-watch", read("electron/helpers/nimbus-watch.swift"));
  add("nimbus-sim", read("electron/helpers/nimbus-sim.swift"));
  add("nimbus-chrome-host", read("electron/helpers/nimbus-chrome-host.swift"));
} catch (e) {
  console.warn("[build-helpers] could not extract Swift sources: " + e.message + " — skipping bundled helpers");
  process.exit(0);
}
let swiftc = "swiftc";
try { cp.execFileSync("swiftc", ["--version"], { stdio: "ignore" }); } catch {
  console.warn("[build-helpers] swiftc not found — skipping bundled helpers (runtime will compile on demand)");
  process.exit(0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nimbus-build-helpers-"));
let ok = 0, failed = 0;
for (const job of jobs) {
  const src = path.join(tmp, job.name + ".swift");
  const bin = path.join(outDir, job.name);
  fs.writeFileSync(src, job.swift, "utf8");
  const args = ["-O"];
  if (job.opts.plist) {
    const pl = path.join(tmp, job.name + ".plist");
    fs.writeFileSync(pl, job.opts.plist, "utf8");
    args.push("-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", pl);
  }
  args.push("-o", bin, src);
  const r = cp.spawnSync(swiftc, args, { encoding: "utf8", timeout: 300000 });
  if (r.status === 0) {
    fs.chmodSync(bin, 0o755);
    try { cp.execFileSync("codesign", ["--force", "--sign", "-", bin], { stdio: "ignore" }); } catch { /* electron-builder re-signs */ }
    ok++;
    console.log("[build-helpers] compiled " + job.name);
  } else {
    failed++;
    console.warn("[build-helpers] " + job.name + " failed: " + String(r.stderr || r.stdout || "").slice(0, 500));
  }
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
console.log("[build-helpers] done: " + ok + " compiled, " + failed + " failed");
process.exit(0);
