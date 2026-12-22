"use strict";
// electron-builder afterPack hook: strip source maps from the packaged app BEFORE
// electron-builder flips Electron fuses and signs the app. Fails the build if any
// .map entry survived inside app.asar so release artifacts never ship source maps.
const fs = require("fs");
const path = require("path");

function stripMaps(root) {
  let removed = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && /\.map$/i.test(e.name)) {
        try { fs.rmSync(p, { force: true }); removed++; } catch { /* best effort */ }
      }
    }
  }
  return removed;
}

function asarMapEntries(asarPath) {
  let list;
  try {
    const asar = require("@electron/asar");
    list = asar.listPackage(asarPath);
  } catch (e) {
    throw new Error("after-pack: cannot inspect " + asarPath + ": " + (e && e.message ? e.message : e));
  }
  return list.filter((p) => /\.map$/i.test(p));
}

function findAsars(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && /\.asar$/i.test(e.name)) out.push(p);
    }
  }
  return out;
}

// electron-builder only writes app-update.yml for zip/dmg targets, so `--dir` builds
// (npm run dist:app) could check for updates but not download them. Add it here.
function writeUpdateConfig(context) {
  const { packager, appOutDir } = context;
  const feed = [].concat(packager.config.publish || [])[0];
  if (context.electronPlatformName !== "darwin" || !feed) return;
  const file = path.join(appOutDir, packager.appInfo.productFilename + ".app", "Contents", "Resources", "app-update.yml");
  if (fs.existsSync(file)) return;
  fs.writeFileSync(file, "provider: " + feed.provider + "\nurl: " + feed.url + "\nupdaterCacheDirName: " + packager.appInfo.updaterCacheDirName + "\n");
}

module.exports = async function afterPack(context) {
  writeUpdateConfig(context);
  const appOutDir = context.appOutDir;
  const removed = stripMaps(appOutDir);
  if (removed) console.log("[after-pack] stripped " + removed + " source map file(s) from " + appOutDir);
  for (const asarPath of findAsars(appOutDir)) {
    const maps = asarMapEntries(asarPath);
    if (maps.length) {
      throw new Error("[after-pack] source maps must not be packaged in " + path.basename(asarPath) + ": " + maps.slice(0, 5).join(", ") + (maps.length > 5 ? " (+" + (maps.length - 5) + " more)" : ""));
    }
  }
};
