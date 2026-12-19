"use strict";
// electron-builder afterSign hook: notarize + staple the macOS app.
// Credentials come from one of:
//   NOTARY_PROFILE (xcrun notarytool keychain profile)
//   APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (App Store Connect API key)
//   APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID (Apple ID)
// Set NOTARIZE_REQUIRED=1 for release builds so missing credentials fail closed.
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

function creds() {
  const profile = process.env.NOTARY_PROFILE;
  if (profile) return { kind: "profile", args: ["--keychain-profile", profile] };
  const apiKey = process.env.APPLE_API_KEY;
  const apiKeyId = process.env.APPLE_API_KEY_ID;
  const apiIssuer = process.env.APPLE_API_ISSUER;
  if (apiKey && apiKeyId && apiIssuer) {
    return { kind: "api-key", args: ["--key", apiKey, "--key-id", apiKeyId, "--issuer", apiIssuer] };
  }
  const appleId = process.env.APPLE_ID;
  const password = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;
  if (appleId && password && teamId) {
    return { kind: "apple-id", args: ["--apple-id", appleId, "--password", password, "--team-id", teamId] };
  }
  return null;
}

module.exports = async function afterSign(params) {
  const { appOutDir, packager } = params || {};
  if (process.platform !== "darwin") return;
  if (!appOutDir) return;
  const required = process.env.NOTARIZE_REQUIRED === "1";
  const found = creds();
  if (!found) {
    const msg =
      "[notarize] no notarization credentials: set NOTARY_PROFILE, APPLE_API_KEY/APPLE_API_KEY_ID/APPLE_API_ISSUER, " +
      "or APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID. Build is Developer-ID signed but NOT notarized.";
    if (required) {
      console.error("ERROR: " + msg);
      process.exit(1);
    }
    console.warn("WARNING: " + msg);
    return;
  }

  let productFilename;
  try {
    productFilename = packager && packager.appInfo && packager.appInfo.productFilename;
  } catch {
    productFilename = undefined;
  }
  const appPath = findApp(appOutDir, productFilename);
  if (!appPath) throw new Error("[notarize] could not find .app in " + appOutDir);

  let zipPath = null;
  try {
    zipPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "nimbus-notarize-")),
      path.basename(appPath, ".app") + ".zip"
    );
    run("ditto", ["-c", "-k", "--keepParent", appPath, zipPath]);
    run("xcrun", ["notarytool", "submit", zipPath, ...found.args, "--wait"]);
    run("xcrun", ["stapler", "staple", appPath]);
    run("xcrun", ["stapler", "validate", appPath]);
    run("spctl", ["-a", "-vv", "--type", "execute", appPath]);
    console.log("[notarize] notarized, stapled and Gatekeeper-accepted (" + found.kind + "): " + appPath);
  } finally {
    if (zipPath) {
      try { fs.rmSync(path.dirname(zipPath), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
};
