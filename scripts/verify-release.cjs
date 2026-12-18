"use strict";
// Verifies the files electron-updater needs are present in dist/ before publishing a release.
const fs = require("fs"), path = require("path");
const dist = path.join(__dirname, "..", "dist");
const need = ["latest-mac.yml"];
const missing = need.filter((f) => !fs.existsSync(path.join(dist, f)));
if (missing.length) { console.error("Missing release assets in dist/: " + missing.join(", ") + " — run npm run dist (not --dir) before publishing."); process.exit(1); }
const yml = fs.readFileSync(path.join(dist, "latest-mac.yml"), "utf8");
const files = [...yml.matchAll(/(?:path|url):\s*([^\s]+)/g)].map((m) => m[1]).filter((f) => /\.(zip|dmg|blockmap)$/.test(f));
for (const f of files) if (!fs.existsSync(path.join(dist, f))) { console.error("latest-mac.yml references missing asset: " + f); process.exit(1); }
console.log("OK — latest-mac.yml and referenced assets are present.");
