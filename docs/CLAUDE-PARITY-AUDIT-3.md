# Claude.app deep-dive vs Nimbus — REA parity audit (2026-12-17, pass 3)

Pass 3 over the shipped Claude desktop app with REA, diffed against Nimbus 0.11.0 source.
Earlier passes live in `docs/PARITY-SPEC.md` (pass 1) and `docs/AUDIT.md` (pass 2 + 4 addenda).
This pass only records what is **new or still open** in the current build, and sets the
target: **Nimbus equal or better everywhere except Anthropic cloud capabilities.**

## Evidence (reproducible)

- Target: `/Applications/Claude.app` — `CFBundleShortVersionString 19.28495.1`, bundle
  `com.anthropic.claudefordesktop`, NSPrincipalClass `AtomApplication` (Electron),
  build-stamp commit `be6e82c95ab7bafdada597dc61e8c231289b62a4` (2026-12-15).
- REA `inspect_artifact` (summary): `app.asar` sha256
  `4e4e63d474b71ab29c7e0583f8bf6745f838b7aaf11d44c654e0d06a9057a468` — 2,918 occurrences,
  9 integrity contradictions (unpacked native companions, observed-untrusted, recorded).
  `ion-dist.asar` sha256 `76136e95aa4c0068f55ffc0e9018bccb8ff2da50dde5b51403e4aa11b3efcc4e`
  — 7,037 occurrences, 0 contradictions.
- REA `analyze_javascript_application` (structure-only, 35 named entry files of app.asar):
  parent `ev_0e86d907329ac1c93c57b4a8e0e150acd57636ccc24c65ed1dd1c7bfd4aaa62e` — 33 files parsed,
  617 findings, 128 IPC channel groups (124 literal channels), 47 context-bridge APIs.
  Six oversized files hit REA alias-state limits (partial coverage, named in Limitations).
- REA `extract_artifact` of ion-dist members (en-US strings = 53,945 messages,
  `custom-3p-gated-imports.json`, entry chunk) and of app.asar `package.json` /
  bundled-skills manifest / frame artifact-type JSONs. REA investigation exported to
  `claude-rea-evidence-bundle.json` (42 records) before reset; helper Mach-O parents:
  chrome-native-host `ev_1cd90992…`, app-cu-helper `ev_c9fd6831…`,
  artifact-app-installer `ev_a0adf4f5…`, claude-ios-sim `ev_a76a70c0…`.
- Static only: nothing was executed. Route/IPC facts are inert-syntax observations;
  runtime reachability is unproven. `index.chunk-*.js` main-process chunks and most of
  the 6,489 ion JS chunks were inventoried, not semantically analyzed (REA retention).

## What Claude 19.x actually is (local surface, observed)

Two ASARs: `app.asar` (Electron main/preload/workers + frame runtime) and `ion-dist.asar`
(the claude.ai-class renderer: 6,489 JS chunks, 128 WASM, Monaco workers, photo-tags worker,
10 locales). Main-process entry points beyond chat/code:

- **Windows**: main, Quick Entry, About, Find-in-page, config-template export, design,
  extension, file viewer, artifact-app, buddy (BLE), computer-use watch-record (chooser + pill),
  local-exec consent, dictation HUD (“sableOtter”: chips, levels, paste-into-field, submit).
- **Workers**: file-index, transcript-search, frame-local (WASM html_rewriter), heavy-work,
  pty-host, shell-path, stall-sampler, emulator-grpc, extensionWorker, mcp-runtime
  (`directMcpHost.js`, `nodeHost.js`).
- **Helpers (Mach-O arm64)**: `chrome-native-host` (Rust; Chrome native messaging,
  `claude-mcp-browser-bridge`), `app-cu-helper` (AX + SkyLight SLS/SLPS event posting,
  space/window-aware grounding with readbacks), `artifact-app-installer` +`-notifier`
  (installs standalone `.app` bundles; verifies caller codesign identity),
  `Claude iOS Sim.app` (FBSimulatorControl/idb bridge), `claude-ssh-askpass` (Go GUI askpass),
  `disclaimer`, `permission-fixer`, `post-update-check`; Squirrel framework (updates).
- **Cowork VM**: `smol-bin.arm64.img` 30 MB MBR disk, partition 1 type 0x0C (FAT32) at
  LBA 2048 — the local agent sandbox VM image. `@ant/computer-use-mcp`,
  `@ant/claude-for-chrome-mcp`, `@ant/imagine-server` are package deps.
- **Bundled content**: skills `docx, pdf, pdf-reading, pptx, xlsx, frontend-design,
  draft-design-system` (tier “always”); frame artifact types `design` + `slides`
  (capabilities: downloads, anchored comments, room, per-path DB rules, assets, MCP servers);
  bundled GitHub MCP server binary and Office365 MCP (MSAL dylib); Automator quick action;
  44-locale main i18n. Info.plist registers `.dxt/.mcpb` (desktop extensions), `.skill`,
  and viewer types for folder/text/pdf/docx/doc/rtf/odt/epub/images; `claude://` scheme;
  `NSUserActivityTypes` = `com.anthropic.claude.code.session` (Handoff) +
  `com.apple.corespotlightitem` (Spotlight). NS* usage strings cover mic, camera, location,
  bluetooth, local network, speech recognition, Apple Events, Documents/Downloads/Desktop.
- **Renderer surface** (route strings from the REA-extracted entry chunk + en-US strings):
  `/chat /code /cowork/projects /epitaxy(/apps) /artifacts /design…`, Android-emulator
  management (118 strings: AVD create via Android CLI, adb, per-action consent:
  control / install-and-run / open-link), voice mode (5 voices, call SFX incl.
  `tool_approval_needed`, dictation-ready), incognito chats, “Claude in Chrome” extension,
  live artifacts, hardware Buddy BLE pairing (scan/pair/PIN/install), artifact apps with
  tray/shortcuts/floating-window capabilities, design systems sourced from plugins
  (`name@marketplace`) or folders (≤1,024 files), config-template export (explicit
  include/exclude list), gateway/bootstrap-3P settings, clawd mascot easter eggs (non-goal).

## Verdict vs Nimbus 0.11.0 (equal-or-better, cloud excluded)

| Area | Claude (local) | Nimbus | Verdict |
|---|---|---|---|
| Chat/Code shell, settings, menus, tray, deep links | Full parity spec | Same, incl. shortcuts editor, Finder Quick Actions absent | **Equal** (minus Finder quick-action) |
| Agent engine, tools, hooks, sandbox, teams, workflows | VM-sandboxed engine | Host engine, Seatbelt, 21/21 hooks, 76 tools, journaled workflows | **Equal/better** (transparency) |
| Cowork | VM image isolation | Folder/worktree copy + Seatbelt, apply-back | **Worse isolation depth** |
| Computer use | AX/SLS helper, per-app approval, background vs full-control, watch-record teach flow | CGEvent helper, always-ask, no AX grounding, no teach flow | **Gap P1** |
| Real Chrome control | Extension + native-host MCP bridge | Built-in/hidden browser only | **Gap P1** |
| iOS Simulator | Bundled idb/FBSimulatorControl bridge | simctl pane + tools, Xcode-dependent | Near |
| Android Emulator | AVD lifecycle + agent control + consent | Absent | **Gap P1** |
| Voice | Global dictation HUD into any field; voice mode | Composer dictation (external Whisper install), `say` read-aloud | **Gap P1** (HUD + bundled STT) |
| Artifacts | Frame editors (slides/design), anchored comments, DB/room, PPTX/PDF export, sheets co-edit, design systems | Artifact window/folders/templates, seeded kinds, KV bridge | **Gap P0/P1 depth** |
| Artifact apps | Standalone `.app` install, tray/shortcuts/floating windows, capability toggles | Absent (in-window artifacts only) | **Gap P1** |
| Skills/extensions | Bundled office `.skill` suite; `.dxt/.mcpb/.skill` Finder install | Folder/zip import, mods system (better) | **Gap P1** (bundle + associations) |
| Connectors | Bundled GitHub + Office365 MCP servers | Google suite BYO-OAuth (better) + generic MCP | Gap P2 (preset servers) |
| Attachments/files | PDF/DOCX/EPUB/image handlers, pdf skill | Text/image only; `Read` refuses PDF | **Gap P1** |
| Search | file-index + transcript-search workers | Linear fuzzy over loaded JSON | **Gap P1** (FTS index beats it) |
| Updates/signing | Squirrel feed, signed/notarized | Adhoc unsigned, stub “Check for Updates” | **Gap P0** |
| Secrets | (config-file extensions; not inspected) | Plaintext JSON keys — no Keychain | **Gap P1** (fix = better) |
| i18n | 44 locales main / 10 renderer | English only | Gap P2 |
| macOS integrations | Spotlight, Handoff, Finder Quick Actions, camera/location (consented content) | `nimbus://` (4 routes) only | Gap P2 |
| Hardware Buddy | BLE pairing to Anthropic hardware | Webhook equivalent | Excluded (hardware) |
| Voice mode model | Cloud voice endpoint | Dictation + TTS loop (local equivalent) | Excluded (cloud endpoint) |
| Cloud (excluded by request) | Accounts/orgs/billing, cloud sessions & environments, Remote Control, frame rooms/collab sync, Tag/Slack, Science, marketplace sync, memory sync | — | Out of scope |

Nimbus is already **better** where Claude is cloud-shaped: offline/local models, BYO Google
OAuth connectors, SSH environments, mods, local routines with templates, and workflow
resume. Do not trade those away for parity.

## Backlog to equal-or-better (local only)

- **P0 — trust/distribution**: Developer ID signing + notarization; real updater
  (electron-updater/Squirrel feed replacing the stub dialog); remove stale 0.2.0 zips.
- **P0/P1 — artifacts depth**: slides/design editors in the artifact runtime (hand-edit,
  highlight-to-ask, present/restyle with design systems), anchored comments, PPTX/PDF
  export; then artifact-app installer (standalone `.app`, notifier, capability toggles).
- **P1 — device control**: Android emulator pane + tools (AVD/adb, per-action consent);
  Chrome native-host bridge (real Chrome via extension, MCP-shaped tool surface);
  computer-use AX grounding + per-app approvals + watch-record teach → skill.
- **P1 — voice**: global dictation HUD (paste into focused field); bundle offline STT
  (whisper.cpp binary) so dictation works first-run — better than Claude’s gateway STT.
- **P1 — files/search/secrets**: PDF/DOCX attachments + `Read` support (+ bundled
  office skills); SQLite FTS transcript/file search (supersedes worker indexes);
  API keys + OAuth secrets into Keychain via `safeStorage`.
- **P2 — polish/integration**: Spotlight indexing + Handoff (`NSUserActivity`) +
  AppIntents/Shortcuts; Finder Quick Action; file associations (`.skill`, Nimbus
  extension bundles); i18n framework + locales; expand `nimbus://` routes
  (open-by-id, artifacts, search, shared-artifact local links); Quick Entry
  “attach file open in other app”; preset GitHub/Office365 MCP server entries.
- **Explicit non-goals**: Buddy BLE hardware, cloud voice endpoint, frame rooms/collab,
  account/marketplace sync, Tag/Science, gateway bootstrap (providers already cover BYO-key).

## Limitations

Static REA analysis only (nothing launched). Main-process `index.chunk-*.js` and most ion
chunks inventoried but not semantically analyzed; six named files hit REA alias limits, so
their IPC/provider facts are partial (47 bridge APIs / 124 literal channels are a floor, not
a census). Route strings came from the REA-extracted entry chunk, not a full router dump.
Nimbus side is code inventory + `docs/AUDIT.md` addenda, not runtime re-verification.
