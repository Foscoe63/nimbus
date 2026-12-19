"use strict";
// Release gate: verifies electron-updater feed/assets and, when a built app is present,
// that the app is signed, notarized, stapled and accepted by Gatekeeper.
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs"), path = require("path");
const dist = path.join(__dirname, "..", "dist");
const need = ["latest-mac.yml"];
const missing = need.filter((f) => !fs.existsSync(path.join(dist, f)));
if (missing.length) { console.error("Missing release assets in dist/: " + missing.join(", ") + " — run npm run dist (not --dir) before publishing."); process.exit(1); }
const yml = fs.readFileSync(path.join(dist, "latest-mac.yml"), "utf8");
const files = [...yml.matchAll(/(?:path|url):\s*([^\s]+)/g)].map((m) => m[1]).filter((f) => /\.(zip|dmg|blockmap)$/.test(f));
for (const f of files) if (!fs.existsSync(path.join(dist, f))) { console.error("latest-mac.yml references missing asset: " + f); process.exit(1); }

const appPath = path.join(dist, "mac-arm64", "Nimbus.app");
if (fs.existsSync(appPath)) {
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
    console.error("Release app failed notarization/signature verification: " + detail);
    console.error("Set NOTARIZE_REQUIRED=1 and notarization credentials before running npm run dist; see scripts/notarize.cjs.");
    process.exit(1);
  }
} else {
  console.warn("WARN: no built app at dist/mac-arm64/Nimbus.app; skipped app signature/notarization verification.");
}
console.log("OK — latest-mac.yml and referenced assets are present.");
