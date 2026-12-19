"use strict";
// Release gate: verifies the electron-updater feed/assets, Electron fuse hardening,
// absence of source maps in the packaged app, and (when a built app is present) that
// the app is signed, notarized, stapled and accepted by Gatekeeper.
// Local checks: node scripts/verify-release.cjs [--skip-signature] [--app-only]
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const dist = path.join(root, "dist");

/** Required fuse states (see electron-builder.yml electronFuses). */
const REQUIRED_FUSES = {
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  GrantFileProtocolExtraPrivileges: false
};

function findApp() {
  for (const rel of ["mac-arm64/Nimbus.app", "mac/Nimbus.app", "mac-universal/Nimbus.app"]) {
    const p = path.join(dist, rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function executableName(appPath) {
  return path.basename(appPath, ".app");
}

/** Read the Electron fuse wire and return a map of fuse name -> boolean (enabled). */
function readFuses(appPath) {
  const binary = path.join(appPath, "Contents", "MacOS", executableName(appPath));
  if (!fs.existsSync(binary)) throw new Error("app executable not found: " + binary);
  const fuses = require("@electron/fuses");
  // Synchronous wrapper around getCurrentFuseWire without blocking the event loop for long: it resolves quickly.
  return new Promise((resolve, reject) => {
    fuses.getCurrentFuseWire(binary).then((wire) => {
      const out = {};
      for (const name of Object.keys(REQUIRED_FUSES)) {
        const idx = fuses.FuseV1Options[name];
        if (idx == null) { reject(new Error("unknown fuse " + name)); return; }
        // FuseState: 48 = disabled ("0"), 49 = enabled ("1"), 50 = removed, 51 = inherit
        const raw = wire[idx];
        out[name] = raw === 49 || raw === "1" || raw === true;
        out[name + "__raw"] = raw;
      }
      resolve(out);
    }, reject);
  });
}

async function verifyFuses(appPath) {
  const states = await readFuses(appPath);
  const wrong = [];
  for (const [name, expected] of Object.entries(REQUIRED_FUSES)) {
    if (states[name] !== expected) wrong.push(name + ": expected " + (expected ? "enabled" : "disabled") + ", got " + (states[name] ? "enabled" : "disabled") + " (raw " + states[name + "__raw"] + ")");
  }
  const summary = Object.keys(REQUIRED_FUSES).map((n) => n + "=" + (states[n] ? "enabled" : "disabled")).join(", ");
  if (wrong.length) throw new Error("Electron fuse check failed: " + wrong.join("; "));
  return summary;
}

function walkFiles(rootDir, predicate, out) {
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && predicate(p)) out.push(p);
    }
  }
  return out;
}

/** Return the list of packaged source maps (inside app.asar, asar.unpacked or extraResources). */
function findSourceMaps(appPath) {
  const found = [];
  const resources = path.join(appPath, "Contents", "Resources");
  const asarPath = path.join(resources, "app.asar");
  if (fs.existsSync(asarPath)) {
    const asar = require("@electron/asar");
    const entries = asar.listPackage(asarPath);
    for (const entry of entries) if (/\.map$/i.test(entry)) found.push("app.asar:" + entry);
    // Be extra strict: also reject embedded sourcesContent payloads inside the asar bytes.
    const raw = fs.readFileSync(asarPath);
    if (raw.includes(Buffer.from('"sourcesContent"'))) found.push("app.asar: embedded sourcesContent");
  }
  const mapFiles = walkFiles(resources, (p) => /\.map$/i.test(p), []);
  for (const p of mapFiles) found.push(path.relative(appPath, p));
  return [...new Set(found)];
}

async function verifyApp(appPath, opts) {
  opts = opts || {};
  const fuses = await verifyFuses(appPath);
  console.log("OK — Electron fuses: " + fuses);
  const maps = findSourceMaps(appPath);
  if (maps.length) throw new Error("packaged app contains source maps: " + maps.slice(0, 10).join(", ") + (maps.length > 10 ? " (+" + (maps.length - 10) + " more)" : ""));
  console.log("OK — no source maps in packaged app (app.asar, app.asar.unpacked, Resources).");

  if (opts.skipSignature) {
    console.warn("WARN: --skip-signature set; skipped Developer ID signature / notarization / Gatekeeper checks.");
    return;
  }
  try {
    execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath], { stdio: "pipe" });
    const cs = spawnSync("codesign", ["-dv", "--verbose=4", appPath], { encoding: "utf8" });
    const info = String(cs.stdout || "") + String(cs.stderr || "");
    if (cs.status !== 0 || !/Authority=Developer ID Application/.test(info)) throw new Error("not signed with a Developer ID Application certificate");
    execFileSync("xcrun", ["stapler", "validate", appPath], { stdio: "pipe" });
    execFileSync("spctl", ["-a", "-vv", "--type", "execute", appPath], { stdio: "pipe" });
    console.log("OK — Developer ID signature, notarization ticket and Gatekeeper acceptance verified.");
  } catch (e) {
    const detail = String((e && (e.stdout || e.stderr)) || (e && e.message) || e).trim();
    throw new Error("Release app failed notarization/signature verification: " + detail + "\nSet NOTARIZE_REQUIRED=1 and notarization credentials before running npm run dist; see scripts/notarize.cjs.");
  }
}

function verifyFeed() {
  const failures = [];
  const need = ["latest-mac.yml"];
  const missing = need.filter((f) => !fs.existsSync(path.join(dist, f)));
  if (missing.length) {
    failures.push("Missing release assets in dist/: " + missing.join(", ") + " — run npm run dist (not --dir) before publishing.");
    return failures;
  }
  const yml = fs.readFileSync(path.join(dist, "latest-mac.yml"), "utf8");
  const files = [...yml.matchAll(/(?:path|url):\s*([^\s]+)/g)].map((m) => m[1]).filter((f) => /\.(zip|dmg|blockmap)$/.test(f));
  for (const f of files) if (!fs.existsSync(path.join(dist, f))) failures.push("latest-mac.yml references missing asset: " + f);
  if (!failures.length) console.log("OK — latest-mac.yml and referenced assets are present.");
  return failures;
}

async function main(argv) {
  const skipSignature = argv.includes("--skip-signature");
  const appOnly = argv.includes("--app-only");
  const failures = [];
  if (!appOnly) failures.push(...verifyFeed());
  const appPath = findApp();
  if (appPath) {
    try {
      await verifyApp(appPath, { skipSignature });
    } catch (e) {
      failures.push(String((e && e.message) || e));
    }
  } else {
    console.warn("WARN: no built app at dist/mac-arm64/Nimbus.app; skipped fuse/source-map/signature verification.");
  }
  if (failures.length) {
    for (const f of failures) console.error("FAIL: " + f);
    process.exit(1);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(e && e.stack || e); process.exit(1); });
}

module.exports = { REQUIRED_FUSES, readFuses, verifyFuses, findSourceMaps, verifyApp, verifyFeed, findApp };
