"use strict";
// electron-builder afterSign hook: notarize + staple the macOS app when
// App Store Connect credentials are present. Without credentials this is a
// no-op (signed-only build) so local packaging never fails on missing secrets.
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

function findApp(appOutDir, productFilename) {
  if (!appOutDir || !fs.existsSync(appOutDir)) return null;
  const entries = fs.readdirSync(appOutDir);
  const appEntry = entries.find((e) => e.endsWith(".app"));
  if (appEntry) return path.join(appOutDir, appEntry);
  if (productFilename) {
    const p = path.join(appOutDir, productFilename + ".app");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function run(cmd, args, opts) {
  execFileSync(cmd, args, { stdio: "inherit", ...opts });
}

module.exports = async function afterSign(params) {
  const { appOutDir, packager } = params || {};
  if (process.platform !== "darwin") {
    console.log("[notarize] skipped: not darwin");
    return;
  }
  if (!appOutDir) {
    console.log("[notarize] skipped: no appOutDir");
    return;
  }

  const profile = process.env.NOTARY_PROFILE;
  const appleId = process.env.APPLE_ID;
  const password = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;
  const hasAppleIdCreds = Boolean(appleId && password && teamId);

  if (!profile && !hasAppleIdCreds) {
    console.warn(
      "[notarize] WARNING: no notarization credentials " +
        "(set NOTARY_PROFILE, or APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID). " +
        "Skipping notarization — build is signed-only and Gatekeeper may block it."
    );
    return;
  }

  let productFilename;
  try {
    productFilename = packager && packager.appInfo && packager.appInfo.productFilename;
  } catch {
    productFilename = undefined;
  }
  const appPath = findApp(appOutDir, productFilename);
  if (!appPath) {
    throw new Error("[notarize] could not find .app in " + appOutDir);
  }

  const submitArgs = ["notarytool", "submit"];
  let zipPath = null;
  try {
    zipPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "nimbus-notarize-")),
      path.basename(appPath, ".app") + ".zip"
    );
    run("ditto", ["-c", "-k", "--keepParent", appPath, zipPath]);
    submitArgs.push(zipPath);

    if (profile) {
      submitArgs.push("--profile", profile);
    } else {
      submitArgs.push("--apple-id", appleId, "--password", password, "--team-id", teamId);
    }
    submitArgs.push("--wait");
    run("xcrun", submitArgs);

    run("xcrun", ["stapler", "staple", appPath]);
    console.log("[notarize] notarized + stapled: " + appPath);
  } finally {
    if (zipPath) {
      try { fs.rmSync(path.dirname(zipPath), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
};
