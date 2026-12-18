"use strict";
// Release helper: given the macOS arm64 update zip, write the .sha256 asset and
// the electron-updater latest-mac.yml feed manifest next to it. Nimbus's updater
// reads latest-mac.yml from the latest GitHub release, so every release must
// upload it alongside the zip or Settings -> Check for updates fails with 404.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const zipArg = process.argv[2];
if (!zipArg) {
  console.error("usage: node scripts/release-meta.cjs <Nimbus-<version>-macOS-arm64.zip> [version]");
  process.exit(1);
}
const zipPath = path.resolve(zipArg);
if (!fs.existsSync(zipPath)) {
  console.error("zip not found: " + zipPath);
  process.exit(1);
}

const base = path.basename(zipPath);
let version = process.argv[3];
if (!version) {
  const m = base.match(/^Nimbus-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-macOS-arm64\.zip$/);
  version = m ? m[1] : require(path.join(__dirname, "..", "package.json")).version;
}
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("invalid version: " + version);
  process.exit(1);
}

const sha256 = crypto.createHash("sha256");
const sha512 = crypto.createHash("sha512");
let size = 0;
const stream = fs.createReadStream(zipPath);
stream.on("data", (chunk) => { sha256.update(chunk); sha512.update(chunk); size += chunk.length; });
stream.on("error", (err) => { console.error(err); process.exit(1); });
stream.on("end", () => {
  const sha256Hex = sha256.digest("hex");
  const sha512Base64 = sha512.digest("base64");
  const dir = path.dirname(zipPath);
  const sha256Path = zipPath + ".sha256";
  const ymlPath = path.join(dir, "latest-mac.yml");
  fs.writeFileSync(sha256Path, sha256Hex + "  " + base + "\n");
  const yml = [
    "version: " + version,
    "files:",
    "  - url: " + base,
    "    sha512: " + sha512Base64,
    "    size: " + size,
    "path: " + base,
    "sha512: " + sha512Base64,
    "releaseDate: '" + new Date().toISOString() + "'",
    ""
  ].join("\n");
  fs.writeFileSync(ymlPath, yml);
  console.log("wrote " + sha256Path);
  console.log("wrote " + ymlPath);
  console.log(yml);
});
