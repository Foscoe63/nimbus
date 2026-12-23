# Nimbus — Project Handoff

Rebranded Electron clone of Claude.app named **Nimbus** (bundle ID `app.nimbus.chat`), built for latest macOS (Xcode 27 / macOS 26, arm64) with a Liquid Glass icon and local-model provider support.

Project root: `/Volumes/Storage/Projects/Nimbus/Nimbus`

---

## 1. What it is

- Local-first chat desktop app. Talks to local or cloud models through OpenAI-compatible and Anthropic endpoints.
- **Providers:** LM Studio, Ollama, oMLX, Custom/OpenAI-compatible, OpenRouter, OpenCode, Anthropic. (Gemini was explicitly declined.)
- Chat history lives in the app's userData folder; nothing leaves the machine unless a cloud provider (Anthropic) is configured.
- Reference screenshots are of **Claude Code desktop**, not Claude.ai chat. Billing, API keys and sign-in are not applicable to a local-model app.

## 2. Stack

- Electron 45.7, electron-vite 6, Vite 8, React 19, TypeScript 7, electron-builder 26 (arm64, `--dir` builds).
- SSE streams are parsed in the **main process** and forwarded to the renderer on IPC channel `chat:chunk`.
- `"type": "module"` was removed so electron-vite emits **CJS** main/preload.
- Preload is emitted at `out/preload/index.js` (rollup input key `index`).
- Preload needs `sandbox: false` so it can `require('electron')`. Keep it.

## 3. Build / run / package

```bash
cd /Volumes/Storage/Projects/Nimbus/Nimbus
npm run build        # electron-vite build (main + preload + renderer)
npm run dev          # dev mode
npm run dist:app     # package -> dist/mac-arm64/Nimbus.app
```

Launch the unsigned packaged app (bypass Gatekeeper first):

```bash
xattr -cr dist/mac-arm64/Nimbus.app
open dist/mac-arm64/Nimbus.app
```

Capturing logs: run `dist/mac-arm64/Nimbus.app/Contents/MacOS/Nimbus --enable-logging=stderr > log 2>&1 &`. Screenshots work with `screencapture -x` now that Screen Recording was granted to the host process.

## 4. Layout

```
electron/
  main/main.ts            App menu, IPC handlers, native About, Settings window,
                          config broadcast, login-item, reveal-data
  preload/preload.ts      contextBridge API (window.nimbus)
  providers/              types.ts, registry.ts, openaiCompatible.ts, anthropic.ts
  store.ts                JSON config + conversations (nested merge onto DEFAULTS)
src/
  App.tsx                 Main app orchestration; renders <Settings/> when ?view=settings
  components/             Sidebar, ChatView, Composer, Message, TypingIndicator, Settings
  lib/                    api.ts (window.nimbus wrapper), providers.ts, types.ts
  styles/globals.css      Layout, theming, settings-window styles
build/icon.icns, Icon/AppIcon.icon   Liquid Glass icon source + compiled icns
```

### IPC surface

| renderer `api.*`       | main channel           | purpose                                  |
|------------------------|------------------------|------------------------------------------|
| getConfig / saveConfig | config:get / config:set | load / persist; set broadcasts `config:updated` to non-settings windows and applies login item |
| get/upsert/deleteConversation | conversations:*  | chat persistence                         |
| listModels / checkProvider | models:list / provider:check | provider discovery / test           |
| sendChat(req, onChunk) | chat:stream (+ `chat:chunk`) | streamed replies                |
| onNewChat              | menu:new-chat          | File > New Chat (Cmd+N)                  |
| onToggleSidebar        | menu:toggle-sidebar    | View > Toggle Sidebar (Cmd+0)            |
| openSettings           | menu:open-settings     | opens the Settings window (Cmd+,)        |
| onConfigUpdated        | config:updated         | main window re-syncs after Settings saves |
| revealDataFolder       | app:reveal-data        | Finder reveal of userData                |

## 5. Settings window (this session's main work)

Settings is now a **separate native window** (`BrowserWindow` loading `index.html?view=settings`, hidden title bar), not the old in-app modal. Left category rail plus content pane; every change **auto-saves**.

Categories, all wired to config:

1. **Account**: profile name.
2. **Appearance**: theme (System/Light/Dark), text-size stepper, code theme.
3. **Code**: dynamic workflows, prompt suggestions, summary and next steps, off-topic behaviour (Ask/Ignore/Start new chat), auto PRs, PRs as draft (disabled unless auto PRs on).
4. **Capabilities**: the four providers: base URL, API key, Load models, Test connection, model picker.
5. **Notifications**: sound, desktop alerts.
6. **Privacy**: keep conversations local, anonymous usage stats.
7. **Wellbeing**: reduce motion.
8. **Desktop app**: open at login (via `app.setLoginItemSettings`), hardware acceleration.

Rail footer: **Reveal data folder**. Esc or Cmd+W closes the window.

`AppConfig` lives in two places that must stay in sync: `src/lib/types.ts` and `electron/store.ts` (DEFAULTS + nested merge in `loadConfig`).

## 6. Verified

- Blank window was fixed and proven earlier: two wrong relative paths in `main.ts` (preload `../preload/index.js`, renderer `../renderer/index.html`). A temporary DOM probe (since removed) reported `title: "Nimbus", rootChildren: 1, hasApp: true`.
- `npm run build` passes after the Settings rewrite (last build: CSS 23.37 kB, renderer JS 1827 kB).
- Earlier packaged build: name Nimbus, id `app.nimbus.chat`, v0.1.0, icon embedded, boots with no errors.

## 7. Settings wiring (all done, tested end-to-end)

Every Settings control now has a real effect. Verified by driving the packaged app over the DevTools protocol against a mock streaming model (scripts: `/private/var/folders/.../T/opencode/nimbus-e2e*.mjs`, 29 checks pass).

| Setting | Effect |
|---|---|
| Theme | `data-theme` on `<html>`, live in both windows |
| Text size | `--msg-font` CSS var drives message, composer and code font sizes |
| Code theme | `data-code-theme` selects highlight palette (Default / GitHub / Dracula / Monokai) via CSS vars; `highlight.js` stylesheet import removed |
| Profile name | Greeting ("Good to see you, Ada") and added to the system prompt |
| Plan complex tasks | System-prompt instruction to outline a plan first |
| Prompt suggestions | Suggestion chips on an empty chat (click sends) |
| Summary & next steps | System-prompt instruction |
| Off-topic requests | System-prompt instruction (ask / answer anyway / suggest new chat) |
| Draft a PR description / Mark as draft | System-prompt instruction (title + description, `[Draft]` prefix). Relabeled from "auto PRs" because Nimbus has no git integration |
| Sound | Web Audio chime when a reply finishes (also previews when toggled on) |
| Desktop alerts | Main-process `Notification` when a reply finishes while the app is unfocused |
| Save chat history | Off = memory only; on-disk history erased at quit (`before-quit`) |
| Telemetry | Removed as a toggle. Nimbus sends none; row is informational |
| Clear all conversations | New button in Privacy; broadcasts `conversations:changed` so the chat window refreshes |
| Reduce motion | `data-reduce-motion` disables all animations/transitions |
| Open at login | `app.setLoginItemSettings` on every save |
| Hardware acceleration | Read synchronously before `ready` and calls `app.disableHardwareAcceleration()`. "Restart now" button appears after changing it |

System prompt is built in `src/lib/systemPrompt.ts` and prepended in `App.send`; it is never stored in the conversation.

### Also fixed while wiring
- **Stop now really cancels**: preload generates a `requestId`, `chat:abort` aborts an `AbortController` passed to `fetch`. Verified the upstream connection closes.
- **Replies were never saved to disk** after streaming. Now persisted on done/stop (empty trailing assistant bubble dropped).
- Settings window applies appearance itself; main window re-syncs through `config:updated`.

## 8. Known limitations / TODO

- Behaviour settings under **Code** are prompt instructions, so how well they are followed depends on the model.
- Desktop alerts and the login item are only testable on a signed/real install; macOS may require notification permission for the unsigned build. Sound and notification paths are wired but the OS-level notification display was not visually confirmed.
- Reference rail items not built: Billing, Usage, Your Claude, Plugins, API keys footer.
- Anthropic requests ignore a custom base URL (hardcoded `api.anthropic.com`).
- `changeProvider` in `App.tsx` is unused (pre-existing).
- Main-process TS relies on undici globals; `npm run typecheck` may report noise that esbuild ignores.
- Provider sources were generated via `String.raw`; if regenerated, byte-scan for doubled backslashes.
- Packaged app is unsigned.

## 9. Testing without Screen Recording or Accessibility

Launch the packaged binary with `--remote-debugging-port=9333 --user-data-dir=<tmp>`, then connect to `http://127.0.0.1:9333/json` and drive the page with `Runtime.evaluate` / `Page.captureScreenshot`. The Settings window is a second page target (`?view=settings`). A mock OpenAI-compatible server on `127.0.0.1:1234` covers chat streaming and Stop.

---

## 10. Parity build (supersedes sections 5-9 above)

Rebuilt to match the reference desktop app structure from REA analysis of /Applications/Claude.app (ASAR inventory+extraction, i18n catalog, live menu dump, window captures, engine string analysis). Specs: docs/PARITY-SPEC.md, docs/AGENTS-SPEC.md. The reference captures were removed from the project; do not add them back, because they showed personal details.

Architecture: one main window (hidden-inset titlebar, Chat|Code switch); Chat mode (greeting composer, project/model/permission pickers, attachments, streaming transcript, artifact Preview); Code mode (folder sessions, env picker+worktree, agent transcript with tool lines/agent cards/permission+question+plan cards/todos, slash commands incl /btw /fork /ultrareview, right panel Details/Changes/Browser/Files/Terminal with xterm+node-pty); in-window Settings modal (12 pages + shortcuts recorder, Plugins with MCP/Skills/Agents); Search modal; Quick Entry + global shortcut; tray; nimbus:// deep links; keep-awake, quiet hours, break reminders, login item, main-owned zoom, Dock bounce; full menu bar from shared/shortcuts.ts (Split View omitted).

Agent engine (electron/agent, electron-free core): streaming tool loop OpenAI+Anthropic, 38 tools with reference names/params incl. LSP, Workflow (child-process agent/parallel/phase/log), SetGoal/GetGoal/PauseGoal stop-check evaluator, browser_open/text/screenshot, screen_capture, Monitor, Cron, memory tools, MCP tools/resources/prompts (prompts surface as skills). Subagents: general-purpose/Explore/Plan (read-only enforced)/fork + markdown agents (~/.nimbus/agents, <cwd>/.nimbus/agents), parallel cap 4, background hand-back, teams+SendMessage resume/relay, worktree isolation. Plan mode approval-gated. Hooks (SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/SubagentStart/Stop/SubagentStop, JSON stdin/stdout, exit-2 deny, updatedInput) via config.code.hooks. Project memory AGENTS.md/CLAUDE.md hierarchy cwd->git-root->user (code.projectMemory). Auto-mode model classifier (code.autoClassifier, hard denylist absolute). Auto-compaction at 80%.

Contract: shared/types.ts AppConfig sections + shared/defaults.ts deep merge + shared/shortcuts.ts + src/types/preload.d.ts (55 methods). Additive goal/hook event-Shape changes listed in Lane D report.

Verification (final build): tsc web+node exit 0; build+dist:app clean; packaged CDP E2E vs mock OpenAI server 7/7 (render, bridge, chat stream+persist, agent Read round-trip, tool line, Settings); Lane D mock proof 57/57 (hooks, LSP stub+real sourcekit, Workflow parallel, teammate resume, goal NOT_MET->MET, classifier ALLOW/DENY, MCP prompt skill, browser_text, screen_capture image). Harnesses in /private/var/folders/.../T/opencode (nimbus-final-e2e.mjs, proof/proof.cjs). Reference app refuses debug switches, so its captures were window screenshots + AppleScript menu dumps.

Remaining limitations: model quality depends on configured provider; no synthetic computer-use clicks/typing (observation only); remote isolation + Workflow resumeFromRunId error clearly; nested-dir memory loads at run start only; hooks/projectMemory/autoClassifier have config but no Settings UI yet (edit nimbus-config.json); Desktop Open System Settings needs x-apple scheme allowlisted in main; app unsigned; hardware-acceleration needs relaunch.

## 11. Mods overhaul — engine fixes, migration, RPC completion (2026-12-15)

Commits: `683528e` fix(mods): complete the mod engine contract · `2d24916` feat(mods): migrate to native form · `374d939` fix(mods): complete remaining RPC surface. Current installed build: /Applications/Nimbus.app (app.asar sha256 6fdf3bc6… at install time; changes every build).

### Bugs found (mods looked broken: token counts zero, next-steps silent, helper-desk cards dead)
- Usage shape: loop emits camelCase (`inputTokens`); mods read engine snake_case (`input_tokens`), and turn.complete carried no usage. `ModHost.turnStep` now normalizes (`normalizeUsage`) + accumulates per turnId|agentId; `turnComplete` merges accumulated usage into `e.usage`. `session.usage` overlays live `lastContextTokens`; cost is `usd: null` (unknown), never fake $0.
- Forks (`$.model.fork`: next-steps, handoff) read conversations from disk via glue `conversationById`. With history-saving off (`privacy.localConversations: false`) the file is stale/absent → always "nothing-to-fork". Glue now reads the in-memory store (`store.getConversationsSync()`, updated on every renderer upsert even when persist is off). Belt-and-braces: run.ts passes `root.messages` on turn.complete; host snapshots it per conversation and hands it to `model.fork` / `session.messages` fallback. `turn.complete` fires AFTER the `done` emit so forks see the persisted final text.
- `setSession` race: renderer re-reports the session on every conversations change; an empty-id report landing mid-run orphaned mod state (state is keyed by convId). Host now ignores empty convId overwrites.
- `agent.spawn` event was never raised, `$.agent.list` returned `[]`, subagent `turn.step`/`tool.call` carried no `agentId`. Fixed in subagents.execute (spawn + completion), loop (agentId/effort), host agent registry.
- Remaining engine surface completed against the authoritative typings at `/Volumes/Storage/Projects/claude-code/mods/types/claude-code.d.ts` (use as contract source; GrizzyCode's host.js has the same gaps Nimbus originally ported):
  events `config.set` (raised around `$.config.set`, returns `{key,value,isApplied,deny?}`), `session.measure` (after root turns + session change, `{context,cost}`), `session.compact` (wraps `maybeCompact`, returns `{tokensBefore,tokensAfter,skip}`; the reference desktop blocks this hook, Nimbus fires it), `session.append` (prompt door in run.ts with image blocks, assistant door in loop, plus the RPC), `engine.create` (contributions collected; workers get a `$.<ns>.<method>` proxy RPCing `engine.call`, which raises `<ns>.<method>` in the owner — skins.markdown).
  RPCs: `$.agent.spawn` (glue finds the active run by conversationId → `subagents.spawnAgent`; `$.agent.register` custom types map to general-purpose with prompt prefix), `$.prompt.read/fill/suggest/compose/submit` (fill modes replace/append/insert; suggest = ghost placeholder + Tab-accept; submit/fill/compose raised through chains with origin `{kind:'plugin',name}`, caller excluded via raise `exclude` opt), `$.turn.abort` (validates turnId vs `currentTurnId` tracked in turnStart; raises `turn.abort`), `$.tool.call` (executes under the active run, permission dialog honored, caller excluded), `$.tool.check` (now raises its event), `$.ui.mount` (snapshot render {id,tree}; mount is test-kit surface in the reference), `$.env.set` (really sets), `$.settings.read` (Nimbus config, apiKeys blanked), `$.session.send` (sendPrompt alias), `$.session.compact` RPC, `$.fs.ancestors`, `$.command.run` RPC.
  Deliberately NOT implemented (absent from the production interface, verified in claude-code.d.ts): `$.process.spawn`, `$.mcp.connect`, `$.prompt.media` — they throw "not available in Nimbus".

### Migration to native Nimbus form (Settings → Mods → Migrate to Nimbus…)
`author.migrateMod`: ports into ~/.nimbus/mods if needed (originals untouched), rewrites text files: `'claude-code'`→`'nimbus'` specifier, `/.claude-plugin/plugin.json`→`/plugin.json`, `/.claude/`→`/.nimbus/`, `CLAUDE_CODE_`→`NIMBUS_` (host env.get mirrors NIMBUS_* back to CLAUDE_CODE_* env). Manifest moves to root `plugin.json` + `"nimbus": true`; host `inspectRoot` accepts both layouts (native preferred except Claude Code source), `pluginRoot` returns the real root for native mods (no fake ~/.claude path / mapPath shimming; legacy mods unchanged). New mods (`author.create`) and the seeded /mods switchboard (glue `seedSwitchboard` runs `migrateSourceText` on the bundled legacy source) are born native. Publish synthesizes `.claude-plugin/plugin.json` in the staged copy for Claude Code marketplaces. Details: docs/MODS.md "Migrating a mod".

### Composer plumbing (prompt.read/suggest/fill modes)
Both composers dispatch `nimbus:prompt-box` {text,cursor,mounted} on change/select/unmount → `src/components/mods/store.ts` → IPC `mods:prompt-box` → `modHost.setPromptBox`. Host pushes `mods:suggest` → store → `nimbus:mod-suggest` → composer ghost placeholder (Tab accepts; ignored while text present or streaming/running). Prefill `apply()` honors mode replace/append/insert with cursor placement.

### Verification (harnesses ephemeral in $TMPDIR/opencode — recreate from these notes)
- Host harnesses (sucrase-load host.ts + real mods, fake env): token/next/helper/reflect/handoff/switchboard + all-18-mods smoke; migration harness in isolated HOME (migrate copies, delete ~/.claude, run migrated mods); RPC harness (probe mod: agent.spawn/register, $.skins.markdown proxy, session.append RPC, config.set, measure, compact, prompt.*, turn.abort, tool.call/check, ui.mount, env.set, settings.read).
- CDP E2E vs mock OpenAI server (SSE + final usage chunk {prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens} — needed for token assertions; method per §9) driving packaged AND dev builds: Turn 1/2 nonzero tokens, ctx nonzero, next-steps render + click sends, probe-mod `$.tool.call` Read with permission-dialog click, `$.agent.spawn` from prompt.submit (toast + helper pane opens).
- Gotcha: token-counter's Hide button persists `{"token-counter:hidden":true}` into ~/.nimbus/mods/switches.json — harnesses clicking Hide poison later runs (reset to `{}`); this masked one packaged E2E round.

### Remaining limits
- `$.settings.read` returns the Nimbus config (keys blanked) as the settings analog — not Claude settings.json sources. `$.session.send` is a sendPrompt alias (no queue semantics). `ui.mount` is a snapshot, not a live-mounted view. Provider quality still bounds model behavior; app unsigned.

## 13. Delegation parity + provider toggles (2026-12-15)

Commits: `a2b22cd` fix(mods): delegation parity · `4cbe452` feat(providers): toggle providers on/off. Release v0.2.0 published on GitHub (tag v0.2.0; assets Nimbus-0.2.0-macOS-arm64.zip + .sha256; bump `758f50e`, badge `ae900f9`). Installed build app.asar ffba8cc7… at install time. This section supersedes §11's `$.agent.spawn` description.

### REA comparison (Claude.app vs Nimbus delegation)
REA `analyze_javascript_application` on /Applications/Claude.app app.asar (sha256 7ab987ed…): 126 IPC channel groups, **none** agent/subagent/spawn — the desktop shell does not implement delegation; Code sessions delegate to the separate engine process (smol-bin.arm64.img, 31 MB Bun image). REA limits on this host: smol-bin is not an openable native format, the firmware extractor needs Linux, and YARA is not installed; ASAR coverage partial (largest chunks hit analyzer resource limits, 44 dynamic IPC ops unresolved). Engine contracts therefore taken from the shipped typings (/Volumes/Storage/Projects/claude-code/mods/types/claude-code.d.ts), consistent with §10/§11. Nimbus already matched on main-agent delegation, built-in types, fork inheritance, background hand-back, teams/SendMessage. Nesting stays root+fork only for the Agent tool (per the §10/AUDIT REA-derived spec); spawn events now carry parentAgentId for fork spawns.

### Delegation parity fixes (a2b22cd)
- `$.agent.spawn`: always background (forced in glue), resolves `{agentId, model}` at start or `{deny}`; answer arrives via turn.complete. The `agent.spawn` event moved from execute() into spawnAgent pre-start (single raise point): hooks may rewrite prompt/description/type/model/background/cwd — read back before policy/messages are built; a fork's type rewrite is pinned/ignored, other type rewrites re-resolve or refuse. Host bottom returns the full event so rewrites propagate; deny refuses before registration/start.
- `agent.offer`: raised at listing time (run.ts filters ctx.agentDefs via host.agentOfferList; skipped entirely when no hook exists) and at dispatch (spawnAgent refuses hidden types). Input `{agent, description, source (builtin→'built-in'), provider:{plugin,tier}}`; result `{isOffered}`.
- `$.agent.register`: full AgentSpec (name ≤64, description+prompt required; tools/disallowedTools/model/effort/permissionMode/maxTurns/skills/initialPrompt/background/omitClaudeMd/isolation), stored as `<plugin>:<name>` (+ bare alias), raised as an event with the caller excluded (deny → throws), returns `{agent}`. Specs convert to AgentDefs in host.customAgentDefs (services listAgentDefs appends them, so the Agent tool lists/dispatches them natively). Shared AgentDef gained disallowedTools/maxTurns/initialPrompt/background/omitClaudeMd (+ widened permissionMode); allowedByDef enforces disallowedTools, buildChildSystem honors omitClaudeMd, spawnAgent honors maxTurns (maxSteps), initialPrompt {{intent}} substitution, def.background force, and input.cwd.
Verification: parity harness (offer filter at listing+single, register spec conversion, spawn deny with no registry entry, rewrite propagation) 7/7; CDP E2E vs mock tool-calling server ($.agent.spawn from prompt.submit resolves {agentId,model} at start; Explore dispatch denied via offer with no spawn event in the probe log; registered parity-probe:runner dispatched by full name and appears in offers). Harnesses ephemeral in $TMPDIR/opencode (parity-harness.mjs, parity-driver.mjs, mock-provider3.mjs).

### Provider toggles (4cbe452)
`providers.<id>.enabled` (default true; undefined = on; never removed). Settings → Providers card switch (dims card, status "Off", Load/Test/Make-default disabled while off). Gates: model pickers hide disabled providers (current selection stays visible; code picker lazy-loads enabled only), default-provider select filters to enabled (effective default falls back to first enabled), registry listModels→[] / check→turned-off error / streamChat error (enabled resolved from config in ipc handlers, not renderer args), AgentHost.start refuses disabled providers (error + done events), mods modelRoute falls back to first enabled provider. Verified CDP E2E lifecycle (seeded Ollama off; LM Studio off → run refused "turned off" → on → works; states persist in config file + UI after restart) + packaged regression.

## 12. Session persistence fix + Always Allow settings page (2026-12-15)

Commits: `793cfbb` fix(store): keep sessions when the storage folder changes · `e988c21` feat(settings): Always Allow page with persisted permission rules. Installed build app.asar sha256 c893fc5b… at install time.

### Sessions disappearing (user report: close app → no sessions)
Root causes were config, not code paths: the live config had `privacy.localConversations: false` (ephemeral mode: persist=false → saves never reach disk, `wipeConversationsIfEphemeral` deletes files at quit — by design, §7 Privacy row) and `desktop.storageFolder` pointed at the repo folder itself (empty). Remediation applied to the real config (both userData dirs are hardlinked — same inode): localConversations=true, storageFolder='' (userData default, where the older conversations file lives). Sessions created while the toggle was off are unrecoverable (never written).
Code hardening in store.ts: loadConversations/loadProjects fall back to the userData file when the primary (storage-folder) list is empty and carry it over (mkdir + write), so changing the storage folder no longer orphans existing data; saves mkdir the parent first. Verified with an isolated profile (nonexistent storage dir + orphaned userData file → migrated on load, upserts persist there).
Future "missing sessions" reports: check `privacy.localConversations` + `desktop.storageFolder` in nimbus-config.json first (Settings → Privacy / Desktop app).

### Always Allow: persisted memos + Settings page
Previously PermissionPolicy memos were per-run in-memory only (RunContext.remembered). Now persisted in `config.code.rememberedPermissions` (`RememberedPermission[]`, shared/types + defaults):
- run.ts seeds ctx.remembered from config at run start; `PermissionPolicy.onRemember` (new PolicyOptions hook, fired in `remember()`) → `AgentDeps.rememberPermission` → services/agentHost `persistRemembered` (dedup by kind+keys+risky, cap 200, serialized writes). Wired in root + subagent policy constructions. Risky memos are never stored (`remember()` early-returns, unchanged).
- Settings → Always Allow (rail group 2, after Code; aliases permissions/remembered): lists rules (kind label + keys), per-rule delete, Clear all with confirm; edits go through config patch (persisted immediately, apply from next prompt since runs re-seed from config). Permission-card tooltip updated ("future sessions").
Verification: permissions unit harness (remember → JSON roundtrip → auto-allow; delete → asks again; read-outside dir scoping); CDP E2E lifecycle vs mock tool-calling server (seeded read-outside rule auto-allows with no dialog → delete in Settings → dialog returns → Always allow re-saves → rule listed after restart). Harnesses ephemeral in $TMPDIR/opencode (perm-unit.mjs, always-driver*.mjs, mock-provider2.mjs).

## 14. Google connectors unified (GrizzyBot model) (2026-12-15)

Ported GrizzyBot's direct-Google path (`Sources/GrizzyBotCore/GoogleOAuth.swift`, `GoogleRequests.swift`, `CalendarReadQuery.swift`, `CalendarEventDraft.swift`, `PluginClient.swift` google cases + `apiErrorMessage`) into Nimbus's Electron/TS shape. Installed build: /Applications/Nimbus.app app.asar sha256 a3643444… at install time.

### Model changes (was: separate per-service sign-ins, random loopback port + `/oauth2/callback`, Drive metadata-readonly)
- ONE unified credential for gmail/calendar/sheets/docs/drive: `electron/agent/google.ts` `GoogleTokenStore {credential}` + `scopesFor(kinds)` (openid, userinfo.email/profile, gmail.modify, calendar+calendar.events, spreadsheets, documents, full drive), unioned with previously granted scopes on re-sign-in (`coversScopes`; openid and userinfo.profile never gate API calls — legacy tokens granted only `email`). `getAccessToken` refuses with a reconnect hint when a service's scopes are missing. Legacy per-kind `google-tokens.json` migrates on load (`migrateLegacyTokenStore`, persisted once; first refresh-token entry wins, scopes stay as granted so unconsented services show "Not connected" until the next suite sign-in).
- Fixed loopback `http://127.0.0.1:8765` (no trailing slash/path), 180s timeout, EADDRINUSE → "Port 8765 is in use…" (simultaneous GrizzyBot sign-in collides the same way there). userinfo is `www.googleapis.com/oauth2/v2/userinfo`; `include_granted_scopes` dropped. `GOOGLE_SETUP_GUIDE` (5 Cloud Console steps) lives in google.ts; Plugins UI shows the exact URI with Copy + console link and a single "Sign in with Google" / "Disconnect Google" (revoke-all) instead of per-service buttons.
- Token expiry skewed 60s early and refresh preserves refresh token/scopes/email (`parseTokenResponse`).

### API parity (electron/agent/google.ts clients, exposed via electron/agent/mcp.ts in-process MCP servers)
- Gmail: `parseGmailDraft`/`buildRawMessage` (JSON/`key:value`/structured, cc/bcc lists, html flag, encoded-word non-ASCII subject, MIME-Version; refusals worded as GrizzyBot's "nothing was sent"), empty reads → `in:inbox`, send requires a returned id.
- Calendar: `parseCalendarReadQuery` (today/tomorrow/yesterday/this week/next week/this month, `yyyy-mm-dd`, ranges `..`/` to `/`…`/` - `, JSON + key:value, placeholders never sent as `q=`, default 30-day window from start of day), display-name → id resolution via calendarList (error lists available calendars), `parseCalendarEventDraft` (all-day exclusive end + same-day bump, timed +1h default incl. naive local datetimes, strict next day-of-month, repeat keywords → RRULE with BYMONTHDAY pin, malformed RRULE rejected, dateless refused), delete accepts bare id or JSON and tolerates 410. create/list return htmlLink/id.
- New SheetsClient (`parseSheetsRef`: bare id / `/d/` URL / `id!Range` / JSON, default `A1:Z200`; read values; append JSON/TSV/CSV rows), DocsClient (create + insertText at index 1 returning edit URL, find via Drive mimeType+fullText, read via structuralElements textRun walk), Drive upload (multipart, mime by extension, folder parent) + fullText search. Full `drive` scope replaces readonly.
- `apiErrorMessage` ported: 401 → reconnect, 403 accessNotConfigured → enable-URL hint, scope-insufficient → re-consent, rate-limit hints; `withAuth` still refreshes once on 401.

### Wiring
- `electron/services/google.ts` rewritten (unified status per kind = credential covers that kind's scopes; `googleConnect(kind?)` optional single-service, UI calls suite; `googleDisconnect()` revoke-all, IPC/preload updated, `src/types/preload.d.ts` status is a 5-kind Record).
- `google-sheets`/`google-docs` server configs added (`agentHost.googleServerConfigs`); MCP tool defs extended (gmail cc/bcc/html, calendar query/allDay/day/repeat/recurrence/timeZone/body, drive search/upload, sheets read/append, docs create/find/read); `refreshGoogleClient` visibility = credential refresh token present (scope errors surface at call time).

### Deliberately not ported
- Composio Connect fallback (GrizzyBot uses it when no Google Client ID/Secret are set) — Nimbus has no Composio layer.
- Keychain interop — GrizzyBot stores its credential in Keychain (`com.grizzybot.app.secrets`, account `workspace-<userId>`); Nimbus keeps its 0600 `google-tokens.json` and does not read GrizzyBot's entry (ACL prompts per app). The same Google Cloud client + `http://127.0.0.1:8765` redirect can be reused, but Client ID/Secret must be entered in Nimbus Settings → Plugins and one suite sign-in done there.

### Verification
- `npm run typecheck` (node+web) and `npm run build` clean; one-off harness (ephemeral in $TMPDIR/opencode/gcheck: tsc-compiled google.ts + check.cjs) mirroring GrizzyBot's GoogleOAuth/GoogleRequests/CalendarReadQuery/CalendarEventDraft tests plus mock-fetch client calls (gmail q/raw headers, calendar window URL + monthly create body, sheets append/read, docs create, drive multipart, gmail-only-scope refusal) — all passed.
- `npm run dist:app` → replaced /Applications/Nimbus.app (xattr -cr), asar contains `127.0.0.1:8765`; smoke launch: process up, clean quit. No live Google account exercised (no credentials in harness).

## 15. Mod tool.call `context` dropped — task bars froze (2026-12-15)

User report: helper-desk task bar stuck at "Tasks 1/11 · 9% / Now: <step 2>" while the routine run kept working (plan state `~/.nimbus/mods-state/plan-<conv>.json` frozen at step 2 in_progress; output files long past that step). Root cause in `electron/mods/host.ts`: the mod contract's `tool.call` result may carry `context` ("what the model reads after the tool's result", claude-code.d.ts ToolCallResult), which helper-desk uses for its plan nudges (`withNudge`: after the 1st non-plan tool call, and again stale after 8 calls without a plan update) and input-router uses for its reminders — but `toolCall()` returned the exec text ignoring `r.context`, and `callModTool()` likewise. Nudges never reached the model, so after the initial plan (from prompt.compose, which Nimbus does deliver) nothing prompted updates. Fix: `appendCtx()` appends `r.context` (string or string[]) to the returned tool text in both `toolCall` and `callModTool`; string `result`s are now returned raw instead of JSON-quoted. Savvy-progress's done counter still advances only when the orchestrator calls its progress tool — that part remains model-driven by design. Verified: typecheck clean; sucrase harness driving real ModHost.toolCall/callModTool with a context-carrying chain (exec path, no-context path, short-circuit mod-tool path) passes.

## 16. Routine stuck on "Running…" after app quit mid-run (2026-12-15)

User report: Top-GitHub routine showed Running… indefinitely. Timeline from ~/Library/Logs/Nimbus/nimbus.log: run started 17:04Z, user's Run-now at 17:25Z correctly got "already running", then the app was quit at 17:31Z (to install the §15 fix) mid-run. `services/routines.ts` persists `lastStatus:'running'` to routines.json at run start and only clears it in the run's finally — a killed process never runs it, and nothing reconciled on load, so the UI (LibraryPage renders Running… straight from lastStatus) showed it forever. The in-memory `running` set was empty after relaunch, so manual/scheduled runs were not actually blocked — only the label was stuck. Fixes: (1) `reconcileInterrupted()` in electron/agent/routines.ts, called from initRoutines: persisted 'running' at startup → 'interrupted' (new RoutineInfo status + LibraryPage suffix), persisted + logged. (2) Anti-hang timeout: executeRoutine gains deps.timeoutMs/abortRun (routineRunner), services pass agentHost.abort(runId) with a generous 2h cap — on timeout the run is aborted and recorded as a timeout error. Verified: sucrase harness (reconcile idempotent; hung startRun aborts at timeout with timed-out error; healthy run unaffected, timer cleared) + typecheck; after install/relaunch, routines.json flips Top-GitHub to interrupted on its own.

## 17. Chat artifacts window + Voice capability (2026-12-15)

REA investigation of Claude.app 19.28495.1 (`app.asar` sha256 4e4e63d4…, `ion-dist.asar` 76136e95…; full-graph analysis partial on the minified bundles, syntax-complete on the two chunks that matter: `assets/v1/shared-1-DSaqgtBF.js`, `assets/v1/ccaadc91e-C8mMu5JH.js`). Observed Claude behavior: artifacts arrive two ways — inline `<antArtifact identifier type title language>` blocks in text (sticky scan, unclosed = still streaming, fenced-code matches excluded, blocks stripped from prose) and a structured `artifacts` tool (`create`/`rewrite` full content, `update` with content or old_str→new_str replace, `version_uuid`/`version_number`). Types: Text `text/plain`, Markdown, Html, Code `application/vnd.ant.code`, Svg, Mermaid `application/vnd.ant.mermaid`, React `application/vnd.ant.react`, Recipe. Desktop main grants the agent read access to the artifact's on-disk folder (`grantArtifactDirReadAccess`, Cowork root). Capabilities screenshot: Artifacts (required for Create-and-edit-files), Charts/diagrams, Create-and-edit files (+ internet-while-making-files/allowed sites), Design systems, Voice (spoken language/style/speed).

Nimbus parity built:
- `src/lib/antArtifact.ts`: fence-aware streaming parser + per-conversation registry (same identifier = new version; unclosed version updates in place). Types/preview/ext maps mirror Claude's mime map.
- Chat: artifact chips in assistant messages; side-by-side pane in ChatView (`ArtifactPanel.tsx`: Preview/Code tabs, version picker, copy, download via `saveTextFile`, present modal, live "Creating" state); auto-opens on new versions, honors user close until next version. HTML preview in sandboxed iframe, Markdown via existing renderer, SVG as image, others as code. Capabilities gating: `artifacts` off renders blocks as fenced code; `createFiles` off hides Download; `charts` adjusts prompt guidance.
- Persistence: finished versions auto-save through `artifact:save-chat` into the existing artifact store (`chat-<identifier>/` folder: meta + raw source + `index.html` preview shim) so they appear in Design/Library (`electron/services/artifacts.saveChatArtifact`).
- Prompt: `artifactInstructions()` in `electron/agent/prompt.ts` teaches chat models the syntax/types/one-per-reply/update-by-re-emit rule, gated by `capabilities.artifacts/charts/createFiles` (threaded through CoreConfig + agentHost mapping).
- Capabilities Settings now mirrors the screenshot rows (Artifacts/Charts/Create-and-edit-files copy) plus a Voice section.

Voice (no prior implementation existed): `electron/services/voice.ts` (main) + `src/lib/voice.ts`/`MicButton.tsx` (renderer) + IPC `voice:status/voices/transcribe/speak/stop`.
- Dictation: mic button in Chat + Code composers; renderer records via getUserMedia/MediaRecorder, resamples to 16 kHz mono WAV in-page (no ffmpeg needed), main transcribes locally. Engine order: whisper-cli + ggml model (~/.cache/whisper.cpp etc.) → MLX Whisper (binary or `uvx --from mlx-whisper`, driver decodes WAV via stdlib since the MLX CLI needs ffmpeg) → openai-whisper; Web Speech live dictation as fallback when no engine. Correct MLX repo ids verified: `whisper-tiny`, `whisper-base-mlx`, `whisper-small-mlx` (default), `whisper-large-v3-turbo`.
- Read-aloud: macOS `say` (voice + rate from Settings; 72 parsed voices), speechSynthesis fallback; per-message Listen button, optional auto-read on reply completion. Settings: dictation/read-aloud toggles, spoken language, Style (voice), Speed, Whisper model presets, engine/mic status, Test voice.
- macOS: `NSMicrophoneUsageDescription`/`NSSpeechRecognitionUsageDescription` in electron-builder extendInfo; media permission handler grants audio-only to own windows.

Verification: typecheck clean (node+web); parser unit tests (closed/streaming/partial-tag/fenced/versioning); packaged isolated-profile CDP E2E — seeded antArtifact conversation renders chip → pane with iframe preview, artifact auto-persisted to disk, `voice:status` = mlx-whisper via uvx, `say` spoke, and a generated WAV transcribed through IPC to the correct text. Installed to /Applications/Nimbus.app (asar sha256 1d346240… matches dist). Note: whisper.cpp CLI path is implemented but was not live-tested (install in progress during the session); MLX path is proven on this Mac.
## 18. Pane layout fixes: mod pane docks, Code artifacts use the side panel (2026-12-15)

Follow-up to section 17 from user report (screenshot): the Helper Desk mod pane (ModsOverlay, position:fixed) covered the chat transcript instead of shrinking it.
- Chat: .mod-pane is now an app-grid item (grid-row:2; grid-column:3; width:min(420px,46vw)) so the middle column shrinks by exactly the pane width (verified in packaged CDP: main 862->442px). Rendering refactored into useModPane()/ModPaneView in ModsChrome.tsx; ModsOverlay({inCode}) skips the docked aside in Code mode.
- Code: the mod pane is a new SidePanel tab kind 'mod' (PaneTab + mod in code/index.tsx; App auto-requests it via requestPane('mod') when a pane appears in Code mode). Same tabs/body chrome via <ModPaneView bare/>.
- Code artifacts: CodeMode watches session messages through the same registry as Chat; finished versions persist via artifact:save-chat and open (deduped by path) in the existing resizable SidePanel Artifact tab - on open for historical artifacts, live for new ones. Transcript strips raw antArtifact blocks to an *[artifact: Title]* note (stripArtifactBlocks in Transcript.tsx).
Verification: typecheck clean; packaged isolated CDP e2e (grid shrink geometry; seeded Code session -> note in transcript, no raw markup leak, chat-code-demo/ saved on disk); installed /Applications/Nimbus.app matches dist.

## 19. Dictation fix (Finder PATH) + microphone picker (2026-12-15)

User report: dictation failed with the MLX CLI ffmpeg error. Root cause: launched from Finder the app inherits a minimal PATH; the uvx Python driver subprocess then failed (silently swallowed), falling back to the mlx_whisper CLI, which shells out to ffmpeg (not installed). Fixes in electron/services/voice.ts: spawn env PATH augmented with EXTRA_BIN_DIRS; driver errors now surface in the thrown message; the uvx driver is preferred whenever uvx exists (covers the now tool-installed ~/.local/bin/mlx_whisper, whose CLI also needs ffmpeg). Verified: clean-env (env -i) packaged CDP transcription OK with whisper + mlx_whisper tool installs present.
Microphone picker: capabilities.voice.micDeviceId ('' = system default) + Settings -> Capabilities -> Voice -> Microphone Select fed by enumerateDevices (labels verified: X19 Bluetooth default + device). startRecording(deviceId) applies an exact deviceId constraint. Note: unsigned rebuilds may re-trigger the macOS mic prompt (TCC is per-signature).

Release v0.3.0 (2026-12-15): sections 17-19 shipped (chat artifacts window, voice dictation/read-aloud + microphone picker, pane layout fixes). Installed /Applications/Nimbus.app app.asar sha256 292b0c0a... matches dist; GitHub release v0.3.0 published.

## 20. Live artifact folders: agent tools + choosable root (2026-12-15)

Claude-style local live artifacts (cloud/server artifacts deliberately out of scope): artifacts are real folders under a configurable root (`config.artifacts.folder`, '' = <userData>/artifacts; Settings -> Capabilities -> Artifact folder Choose/Reset, existing artifacts copy-merged on move via artifact:set-folder).
- Agent tools (electron/agent/tools/artifacts.ts, registered in STATIC_TOOLS, allowed by PermissionPolicy inside artifactsRoot): CreateArtifact (stable slug id, full index.html, optional contained assets, schemaVersion 1 meta; pre-validates asset paths so no partial folders), UpdateArtifact (full replace or Claude-style old_str/new_str patch, optional retitle), ListArtifacts, ReadArtifact (meta + index.html, 200k cap). Routine/coding prompt (ENGINE + envBlock artifacts path) instructs reuse: list -> read -> update the same id across runs.
- Verification: tsc-compiled tool unit test (create/read-back/patch/replace/list, duplicate refusal, asset escape refusal with no partial folder, availability gate); packaged CDP folder-switch test both directions with copy-merge (custom tree + config persisted, reset restores ''). Installed /Applications/Nimbus.app asar sha256 45d7a080... matches dist (pre-release build).

Release v0.4.0 (2026-12-15): section 20 shipped. Installed /Applications/Nimbus.app app.asar sha256 d6ebecce... matches dist; GitHub release v0.4.0 published.

## 21. Chat scroll-strand fix (2026-12-15)

User report: clicking a chat (Morning Brief Artifact) showed a blank transcript. Content/config verified fine in isolation; root cause was the viewport stranded past the thread end when message heights changed after opening (async mod masks). Fixes: ChatView pins to bottom on thread resize while stick-to-bottom is armed (ResizeObserver) + delayed re-pin on conv switch; re-clicking the already-open chat in the sidebar dispatches nimbus:chat-scroll-bottom to recall the thread.

Release v0.5.0 (2026-12-15): artifactsDir dynamic-resolution fix (folder changes apply to agent runs without restart) + section 21 scroll fix. Installed /Applications/Nimbus.app app.asar sha256 48f67b20... matches dist; GitHub release v0.5.0 published.

## 22. Open artifacts in the built-in browser (2026-12-15)

User report: opening the Morning Brief artifact failed with 'Only http(s) (or data:) URLs can be opened.' (electron/agent/tools/browsert.ts URL gate; the Browser pane webview itself already allowed file:).
- BrowserOpen now accepts file: URLs contained in the artifacts root or app-data dir (isInsideDir check); other file: URLs still refused. Hidden-window driver (host.ts per-run ElectronBrowserDriver) then loads it for text/screenshot in any mode.
- Artifact pane gains an Open in Browser button (Globe): dispatches nimbus:open-browser-url with file://<entry>; App switches to Code mode and requests a Browser pane tab for that URL (CodeMode paneRequest browser+path branch dedupes by URL). Entry path tracked in ChatView from artifactSaveChat results.
Verification: browsert unit test (inside/outside/traversal/https); packaged CDP flow (chat artifact -> Open in Browser -> Code Browser tab webview src=file://.../chat-morning-brief/index.html, tab titled by page). Installed /Applications/Nimbus.app asar sha256 3e62ecb4... matches dist (pre-release build).

Release v0.6.0 (2026-12-15): section 22 shipped. Installed /Applications/Nimbus.app app.asar sha256 22017547... matches dist; GitHub release v0.6.0 published.

## 23. Routine awareness: ListRoutines/RunRoutine tools + prompt guidance (2026-12-15)

User report: agent was not aware of routines and struggled to find one when asked to build an artifact from it. Root causes: no tool enumerated user routines (CronList only covers cron-kind jobs) and no prompt mentioned routines.json.
- ListRoutines (read-only, query filter) returns id/title/enabled/schedule/lastRun/lastStatus/lastConversationId + instructions excerpt via routinesHost.listRoutines() (services/routines) with appDataDir/routines.json file fallback; RunRoutine triggers a run by id (root only). PermissionPolicy allows ListRoutines outright.
- Prompt: Routines section in ENGINE + chat prompt, and envBlock routines-file line. Artifact-from-routine flow spelled out (find -> follow instructions or RunRoutine -> CreateArtifact/UpdateArtifact with stable id).
Verification: typecheck clean; compiled-tool test against the real routines.json (Morning Brief found by query with schedule/lastRun/instructions; no-match and missing-host paths clean); packaged build installed (pre-release).

## 24. Conversation-loss guard + Morning Brief restore (2026-12-15)

User report: clicking Morning Brief Artifact showed a blank chat (persistent across relaunch, unlike the section 21 scroll strand). Live CDP probe of the real instance: ChatView mounted with the right conv but messages=[] in renderer state, while the storage file still had 8 messages. A subsequent send/pin from that empty state persisted over the file at 17:27 (messages replaced by the single new user message). Exact empty-state trigger not fully isolated (merge/boot race suspected); data was recoverable from an earlier copy made during diagnosis.
- Restore: merged the preserved 8-message copy + the new user message + pin, upserted through the live app (9 messages render; file verified).
- Guard: electron/store.ts upsertConversation refuses empty-messages overwrites of a stored non-empty conversation (keeps stored messages), so no stale-state write can clobber a transcript again.
Installed /Applications/Nimbus.app asar sha256 328ad679... matches dist (pre-release build).

Release v0.7.0 (2026-12-15): sections 23-24 shipped. Installed /Applications/Nimbus.app app.asar sha256 6558bad1... matches dist; GitHub release v0.7.0 published.

## 25. Empty chat opens its matching artifact (2026-12-15)

User clarified the blank Morning Brief chat was intentional: they had removed the messages expecting a sidebar click to open the artifact in the browser. (The section 24 restore therefore raced their own clearing; the preserved 8-message copy is kept in the opencode tmp dir if ever wanted back.)
- EmptyChatArtifact (ArtifactPanel.tsx): a chat with no messages looks up the artifact library for a name match (slug of chat title vs artifact id/title) and renders its index.html preview inline with an Open in Browser button (file:// entry -> Code Browser tab). Wired in ChatView when msgs.length===0.
- Design artifact viewer gained the same Open in Browser button.
Verification: typecheck clean; packaged CDP flow (empty 'Morning Brief Artifact' chat + saved morning-brief artifact -> inline preview iframe -> Open in Browser -> Code Browser webview src file://.../chat-morning-brief/index.html). Installed /Applications/Nimbus.app asar sha256 4cca52ec... matches dist (pre-release build).

v0.8.0 (2026-12-15, released): sections 25-27 committed (c19198d) and published as GitHub release.

Addendum (2026-12-15): the empty-chat trigger widened from msgs.length===0 to 'no assistant messages' after live-profile testing showed the chat kept its first user message (user had removed the rest expecting the artifact to open). Verified on the real profile: sidebar click -> inline artifact preview -> Open in Browser -> Code Browser tab on file:///Volumes/WorkSpaces/Nimbus/Artifacts/morning-brief/index.html (screenshot-verified). Installed asar sha256 5758247a...

## 26. Artifact bridge (window.ArtifactStore) + Morning Brief migration (2026-12-15, committed)

Artifacts can now persist state through Nimbus instead of localStorage (blocked in sandboxed previews - verified live: Morning Brief script died at its localStorage todo init inside the chat iframe).
- Host: useArtifactBridge (src/lib/artifactBridge.ts) answers postMessage requests only from the exact artifact iframe (e.source check), with the artifact id taken from host state, never the page. Backing store: per-folder .artifact-store.json via pure kv helpers in electron/agent/artifacts.ts (folder resolution mirrors saveChatArtifact chat-<id> naming; 1MB value cap) + IPC artifact:kv-get/set/delete/keys.
- Shim (ARTIFACT_BRIDGE_SHIM): window.ArtifactStore.get/set/remove/keys over postMessage with localStorage fallback (Browser-pane webviews have no bridge channel); auto-injected doctype-safely (injectArtifactBridge) into Chat pane, empty-chat preview, Present, and Design viewer previews.
- Morning Brief patched in place: shim inlined, todos/notespersist via ArtifactStore (localStorage fallback retained).
Verification: KV helper unit tests (resolution/caps/delete/keys); packaged CDP flow (kv roundtrip via IPC, page renders error-free in sandboxed preview with live weather; earlier blank frame traced to a mangled shim closing tag from the patch extraction + Little Snitch holding the Tailwind CDN, both fixed/resolved). Installed /Applications/Nimbus.app asar sha256 cc31ca30... matches dist. Uncommitted on top of v0.8.0.

## 27. Offline artifacts: Top-GitHub/Morning Brief de-CDNed + creation guard + routine refresh (2026-12-15, committed)

Diagnosed from a transcript export (/Users/ewg/Desktop/Top-GitHub Routine Extracted Into Artifact.md): the rebuilt artifact depended on cdn.tailwindcss.com + Google Fonts for all layout; the agent misdiagnosed the rendering failure as file:// CDN restrictions (actual blockers: Little Snitch prompt + pre-fix browser_open gate) and falsely claimed routine runs would auto-update it (routine instructions never mentioned the artifact).
- Both affected artifacts patched to inline the Tailwind runtime (fetched once, inserted verbatim; verified zero external resource tags remain - plain <a href> GitHub links only) and dropped Google Fonts (system stacks were already the fallback). Morning Brief keeps its live-data fetches (weather/calendar by design).
- Top-GitHub routine instructions now append: refresh artifact top-github-routine via UpdateArtifact with fully self-contained offline HTML on each run (routines.json edited with backup in opencode tmp).
- Prevention: findExternalResources() in electron/agent/artifacts.ts; CreateArtifact/UpdateArtifact refuse external resource refs (script/link/img/iframe src/href, @import, url()) with inline-it guidance; ENGINE + chat artifact prompts require self-contained offline pages and no longer suggest CDN libraries.
Verification: guard unit tests (CDN/fonts/@import detected - @import matches two patterns, count=2; plain links allowed; CreateArtifact refuses CDN with no folder left, allows inline); packaged Browser-tab screenshot renders Top-GitHub cards/table fully styled from local file with no network dependency. Installed /Applications/Nimbus.app asar sha256 41bea6b0... matches dist. Uncommitted on top of v0.8.0.
Addendum (2026-12-15): card trigger widened further - shows whenever a library artifact matches the chat name and is not already an inline chip (registry check), regardless of assistant replies (Top-GitHub conv gained assistant messages from the offline-fix run, which suppressed the card). Verified live on the real profile: Top-GitHub click -> card -> Open in Browser -> file:///Volumes/WorkSpaces/Nimbus/Artifacts/top-github-routine/index.html in Browser tab. Installed asar sha256 28b90a60...

## 28. Sidebar projects rework (2026-12-15, local build, uncommitted)

User report: Create Project appeared to do nothing; projects missing from Code sidebar; no add-existing, no per-folder new session; projects shown in Chat sidebar instead.
- Root cause of 'nothing happens': in Code mode a saved project was invisible (projects only rendered in the Chat sidebar), so creation looked like a no-op. Modal now toasts on save and, in Code mode with a folder set, immediately starts a session there.
- CodeSidebar: New project / Add existing... buttons under the Folders heading; projects are first-class groups (path projects by folder merged with projectId sessions; path-less projects by projectId under synthetic keys, realCwd-guarded menu actions). Folder menu now wired: New session here (createSession cwd), Pin folder (config.code.pinnedFolders).
- Chat sidebar: Projects section removed (project chats now flow into Recents); Pinned (always rendered) and Recents headings gained + buttons - Recents + = new chat, Pinned + = new chat that starts pinned (draftPinnedRef applied in startChat).
Verification: typecheck clean; packaged CDP flows (modal create closes and project appears in Code sidebar; path project seeded via API shows with New session here in its folder menu; chat headings are [Pinned, Recents] only). Installed /Applications/Nimbus.app asar sha256 c593acca... matches dist. Uncommitted on top of v0.8.0.

## 29. Compaction threshold setting, manual-compact feedback, memory generation, skills roots (2026-12-15, local build, uncommitted)

Four user reports addressed:
- Settings -> Desktop App gained Auto-compact at (50-90%, default 80): config.desktop.compactionThreshold wired through CoreConfig.compactThreshold to both engines - main-process maybeCompact (electron/agent/compact.ts) and renderer code-mode launch check (useAgentRun) - and DetailsPane hint text is now dynamic.
- Manual /compact appeared to do nothing: compactSession silently returned false when no live rec existed or the transcript was empty, and a hung provider stream never resolved. Now: ensureRec fallback from host sessions, visible 'Nothing to compact yet' notice, 120s summary timeout, and SessionView toasts on failure.
- Your Nimbus memory stayed at 0 items: the generateFromChats toggle had NO implementation anywhere. maybeGenerateMemory (electron/agent/memoryGen.ts) now runs after root runs finish (fire-and-forget in run.ts finally): extracts up to 5 durable facts via oneShot, dedupes against deps.memory.list(), respects generateFromChats/useMemory/includeSensitive (CoreConfig fields added).
- Skills/Mods 'gone': ~/.claude was deleted with Claude Desktop (Trash empty; Time Machine local snapshots from today exist if recovery is wanted). Skills discovery (skillDirs) now also scans ~/.agents/skills and ~/.config/opencode/skills - 75 skills found incl. agent-cli (was 1). Claude-source mods/plugins/agents under ~/.claude remain gone with the folder; Nimbus-native ~/.nimbus items unaffected.
Verification: typecheck clean; memoryGen unit test (save/dedupe/sensitive-prompt/toggle-off); packaged CDP (skillsCount=75, Desktop Auto-compact row present at 80%, /compact in a seeded code session surfaces Could-not-compact feedback instead of silence). Installed /Applications/Nimbus.app asar sha256 290a12c2... matches dist. Uncommitted on top of v0.8.0.

## 30. Settings audit fixes (2026-12-15, local build, uncommitted)

Full settings sweep (152 config keys traced to consumers; 48 settings API calls verified present in preload): dead toggles wired, misleading labels corrected, orphan keys removed.
- yourNimbus.memory.searchChats: implemented - agentHost deps.searchChats(query, excludeId) scores past-conversation messages by keyword overlap; run.ts injects top excerpts into projectInstructions when enabled (CoreConfig.searchChats mapped).
- capabilities.autoOpenFiles: useAgentRun onEvent opens html/svg Write/Edit artifacts via host.onAutoOpenFile (CodeMode wires it to openArtifact) when enabled + browserTools on.
- notifications.events.scheduledTasks: routineRunner notify now gated by CoreConfig.scheduledTaskNotify (mapped from the toggle).
- desktop.openLinksInBuiltInBrowser: markdown link clicks dispatch nimbus:open-browser-url when enabled, else external browser.
- code.archiveInactive: startup sweeper in initRoutines archives unpinned code sessions idle past 7/30d (verified: seeded 40d session archived on relaunch).
- Relabeled: autoPRs is prompt guidance only (draft PR text), not automation - rows renamed accordingly. Removed orphan keys code.autoFixPRs / code.autoArchiveAfterPR / privacy.telemetry (no UI, no consumers).
Verification: typecheck clean; memoryGen already unit-proven; packaged CDP (archive sweep on relaunch; markdown link routes Chat -> Code Browser tab with toggle on). searchChats/autoOpen/scheduledTasks wiring verified by code path + typecheck (need a live model run to exercise end-to-end). Installed /Applications/Nimbus.app asar sha256 c90c68a3... matches dist. Uncommitted on top of 813d1fc (v0.8.0 + sections 28-29 pending in same tree).

## 31. OpenCode-style tool-call grouping (2026-12-15, local build, uncommitted)

Transcripts no longer list every tool call. Consecutive calls collapse into one summary line ('Ran 1 command · Read 2 files · Edited 1 file' - src/lib/toolSummary.ts buckets bash/other->Ran, read-ish->Read files, write/edit->Edited files) with a hover-revealed caret at the right edge; clicking expands the original ToolLine/ToolChip rows (ToolGroup component in src/components/chat/ToolGroup.tsx, shared). Applied in Code transcript (per assistant message; verbose view defaults expanded), subagent NestedTranscript (consecutive runs), and Chat message tool chips. Focus view's old toolsum button removed (group subsumes it).
Verification: typecheck clean; packaged CDP both modes (summary text exact, collapsed=0 rows, expand reveals 4 chips in Chat; Code summary asserted, same component). Installed /Applications/Nimbus.app asar sha256 5c4f790f... matches dist (pre-release build).

Release v0.9.0 (2026-12-16): sections 28-31 shipped. Installed /Applications/Nimbus.app app.asar sha256 ba0a9a5f... matches dist; GitHub release v0.9.0 published.

## 32. Interleaved commentary between tool groups (2026-12-15, local build, uncommitted)

Transcript now matches OpenCode: commentary text stays between tool-call groups instead of all text lumped before one summary. ChatMessage gained optional segments (text | tools runs, shared/types + src/lib/segments.ts with legacy mirror sync: content=joined text, toolCalls=flattened - old consumers untouched). Both streaming engines (code useAgentRun text/tool_call handlers, chat useChatEngine flush) append into ordered segments live; Code Transcript and Chat AssistantMessage render segments in order (text via existing markdown/artifact paths, tools via ToolGroup); buildHistory expands segments into pseudo-messages so provider history/context estimates are unchanged. Legacy messages without segments render as before.
Verification: typecheck clean; packaged CDP in BOTH modes with segmented seed data - DOM order is exactly text -> Ran 1 command -> text -> Read 2 files -> text -> Edited 1 file -> text (screenshot-verified in Chat). Installed /Applications/Nimbus.app asar sha256 78a1ea7b... matches dist. Uncommitted on top of v0.9.0.

## 33. Commentary between tool groups: prompt narration + tool-only folding (2026-12-15, local build, uncommitted)

User screenshot showed stacked 'Ran 1 command' lines with no commentary between. Diagnosis from stored data: segments record correctly live, but the model emitted zero text between calls (consecutive tool-only assistant messages) - partly because the ENGINE prompt literally said 'Do not narrate every tool call'.
- Prompt: ENGINE now instructs one-sentence narration before each tool batch and a brief note after results; CHAT_ENGINE adds the same guidance.
- Display: foldToolOnlyMessages (src/lib/segments.ts) merges consecutive tool-only assistant messages into one grouped summary in the Code transcript (Chat already accumulates one placeholder per run, so interleaving was already segment-correct there). Expansion still shows every original row; AgentCard byCall lookup unaffected (call ids preserved).
Verification: typecheck clean; packaged CDP (three consecutive tool-only messages render as ONE head 'Ran 1 command · Read 1 file · Edited 1 file', expand reveals all rows). Installed /Applications/Nimbus.app asar sha256 4840b30b... matches dist. Uncommitted on top of v0.10.0.

## 34. Auto-compact undercount fix + mod-bridge hardening (2026-12-15, local build, uncommitted)

User report: context pill at 91% but auto-compact never fired; suspected the savings-proof mod (it hooks session.compact). Diagnosis: the mod handler is correct (awaits next(), returns result; its comment says the hook is blocked on Claude desktop, not here). Real cause: loop.ts called maybeCompact(inst,false,'') - estimate excluded the system prompt and tool schemas entirely, so the engine saw a comfortable margin while the UI pill (which counts tools + base) showed 91%. Providers that don't report usage left lastInputTokens at 0, removing the other signal.
- loop.ts now collects tools before the check and passes toolsEst (defs JSON) + systemEst (systemOverride/def systemPrompt/projectInstructions/req.systemPrompt) as estBase; maybeCompact adds estBase to both pre/post estimates.
- Hardening: maybeCompact catches bridge throws and runs the summarizer directly (identity check avoids double-exec if a mod already ran it) - no mod can block compaction.
Verification: compact unit test with stubbed oneShot (below threshold without base = no-op; above with base = compacts, summary injected, tail kept) incl. throwing-bridge fallback; typecheck clean. Installed /Applications/Nimbus.app asar sha256 recorded at release. Uncommitted on top of v0.10.0.

## 35. Stuck-loop breaker + prompt hardening from MacPad session diagnosis (2026-12-15, local build, uncommitted)

Diagnosed the 'Use codegraph...' session (377 msgs): 322 Bash calls vs 9 codegraph_explore, repeated wrong-path Reads (3x vs 4x MacPad nesting), python-heredoc dumps of Nimbus's own app.asar, 24x 429 retries - a death spiral of shell exploration + context flooding. REA on Claude.app 19.9903.1 (/Volumes/Storage/Claude.app; app.asar bc01b0c6) covered index.chunk-7rAXeZx9 + DUBkTwug (evidence ev_ac862ce5): managed-config maxTurns (default 100 scheduled) + autoCompactWindow confirmed; loop internals are server-side (no desktop loop-detection strings found) - breaker is Nimbus-original.
- StuckDetector (electron/agent/stuck.ts, per-instance WeakMap): blocks the 6th identical call (name+stable-args fingerprint) with a change-approach error; one reminder at 3 repeats and at 4 consecutive tool errors, injected into the tool result via execTool finish() in loop.ts (single funnel for Chat + Code + subagents).
- Prompt: ENGINE now forbids Bash file reading/searching (cat/head/sed/awk/find/grep/python heredocs), steers to Read/Glob/Grep/CodeGraph, and tells the model to verify a path once with Glob/ls instead of retrying guessed variants; CHAT_ENGINE gets the same tool guidance. Existing loop strengths confirmed: 30k-char spillOrTruncate with spill files, parallel tool batches, maxSteps (default 40, config maxAgentSteps).
Verification: typecheck clean; StuckDetector unit tests (allow x5, reminder at 3, block at 6, order-insensitive fingerprint, error-streak reminder); packaged build contains the new prompt text (asar grep) and smoke-launches. Installed /Applications/Nimbus.app asar sha256 recorded at release. Uncommitted on top of v0.10.0.

## 36. Stability pass: atomic writes, stream watchdog, error boundaries, tests, estimation, signing (2026-12-15, local build, uncommitted)

Implemented the five-item stability list from the settings audit follow-up:
1. Atomic writes: store.ts writeJsonAtomic (tmp+rename) for config/conversations/projects + one-generation .bak before conversation/project overwrites (curbs the truncate-on-crash corruption class behind earlier fallback rescues). Routines already used tmp+rename.
2. Provider stream idle watchdog in loop.ts streamTurn: 120s without data aborts with a clear error (AbortController chained from the run signal; reset on text/thinking/retry chunks).
3. ErrorBoundary (common) around Chat and Code surfaces with a reload card; componentDidCatch + window error/unhandledrejection listeners forward to the main log via new log:renderer IPC (services/log). Blank-panel incidents are now diagnosable from nimbus.log.
4. Permanent test suite: npm test (tests/run.mjs) compiles pure modules and asserts 20 cases - segments interleave/mirror/fold, tool-summary grammar, stuck detector, CJK-aware estimation, KV resolution/caps, external-resource guard.
5. Estimation + signing: shared CJK-aware estimateTextTokens (src/lib/estimate.ts) used by main compact estimate and renderer context estimator identically; electron-builder identity set to ad-hoc "-" (consistent designated requirement; full TCC stability across rebuilds still requires a Developer ID cert - documented limitation).
Verification: typecheck clean; npm test ALL PASS (20); packaged build installed (asar sha256 recorded at release), codesign shows ad-hoc Identifier app.nimbus.chat, isolated smoke launches. Uncommitted on top of v0.10.0 tree.

## 37. Skill presets in Desktop settings (2026-12-15, local build, uncommitted)

Settings -> Desktop App gained a Skill presets section (Everyday use / Coding / Research / Design & UI radio-style toggles + derived Custom badge). Presets (src/lib/skillProfiles.ts) enable only curated minimal sets plus a 4-skill core (workspace-memory, ai-memory-retrieval, ai-memory-handoff, using-agent-skills); applying one rewrites capabilities.disabledSkills over discovered user skills (MCP prompt skills untouched) and toasts with the restart caveat. Manual changes in Plugins -> Skills flip the derived state to Custom automatically (detectSkillProfile compares enabled set vs presets). Counts from the 75 discovered skills: Everyday 15, Coding 43, Research 21, Design 17.
Verification: typecheck clean; test suite extended (preset disable/keep/core/MCP-untouched, detect coding, override->custom) ALL PASS; packaged CDP flow (75/75 enabled -> Coding preset 43 enabled with swift on/design off + toast -> manual disable -> Custom Active after reload). Installed /Applications/Nimbus.app asar sha256 0130a4af... matches dist. Uncommitted on top of v0.10.0 tree.

## 38. Skill preset picker in composers + user-created presets (2026-12-15, local build, uncommitted)

- SkillPresetPicker (src/components/chat/SkillPresetPicker.tsx) sits in the prompt toolbar in both surfaces: Chat Composer cm-bar and Code Composer cd-footer (next to Plan/Model pickers). Menu lists built-in + user presets with the active one checked, plus All skills; applying rewrites capabilities.disabledSkills globally (same mechanism as Settings presets) with a toast. Refreshes on mount/menu-open/window focus.
- Settings -> Desktop App -> Skill presets gained a creator: name + searchable checkbox list of discovered skills (None/All helpers) -> saved to config.desktop.skillPresets {name, skills} and applied immediately; custom rows get a Delete button. skillProfiles.ts generalized: allSkillPresets(customs) (key user:<index>), computeDisabledForSet(names), detectSkillProfile(skills, customs).
Verification: typecheck clean; test suite extended (custom set disable/keep/MCP-untouched, detect custom preset key, fallback to Custom, allSkillPresets merge) ALL PASS; packaged CDP full flow (create 'Minimal Test' with only workspace-memory selected -> skillsList enabled user set is exactly [workspace-memory], preset persisted in config, Chat composer picker menu lists it and label resolves to Minimal Test after refresh). Installed /Applications/Nimbus.app asar sha256 03ec64d6... matches dist.

Release v0.10.0 (2026-12-16): sections 33-38 shipped. Installed /Applications/Nimbus.app app.asar sha256 03ec64d6... matches dist; GitHub release v0.10.0 published.

## 39. Model selection semantics: session picks no longer rewrite the global default (2026-12-15, local build, uncommitted)

User report: choosing a model in chat kept dropping back to the provider-settings model; the provider card model should be that provider's default, overridable per session. Diagnosis: App pickModel wrote defaults.model on EVERY chat pick (polluting the global default with session choices), and Providers setDefaultProvider clobbered defaults.model to the card model whenever its model cache missed (keep=false on empty cache), so defaults/model resolution kept collapsing back to card values. Code-mode picker path (SessionView patch -> conv only) was already correct.
- pickModel: with an active chat open it now writes ONLY the conversation (providerId/model); defaults are written only from the Home screen (no active chat) where the pick seeds the first chat.
- setDefaultProvider: never blanks the default model on a cache miss - falls back to the current default instead of ''.
Semantics now: provider card model = that provider's fallback default; Settings Defaults = global default for new sessions; in-session picker = per-session override that sticks (verified live on the real profile: pick @preset/free-models in a Code session -> conv.model changed, defaults.model unchanged, trigger stuck; test conversation restored and seeded test conv deleted). Installed /Applications/Nimbus.app asar sha256 1ee35f9a... matches dist (pre-release build).

Release v0.11.0 (2026-12-16): section 39 shipped. Installed /Applications/Nimbus.app app.asar sha256 059af333... matches dist; GitHub release v0.11.0 published.

## 40. Remove project from Code folder menu (2026-12-15, local build, uncommitted)

Folder actions (CodeSidebar ⋯) gained Remove project for groups backed by a saved Project (path or path-less): confirmation dialog states files/sessions stay on disk, then App deleteProject removes only the project entry (chats detach to Recents; folder groups fall back to plain cwd grouping). Plain non-project folders get no such item. Testing exposed a double-confirm: App wrapped onProjectDelete in its own ConfirmDialog, so the CodeSidebar confirm click landed on a second unseen dialog and nothing deleted - wrapper removed (CodeSidebar confirm is now the single gate; onProjectDelete's only remaining caller is this forwarding).
Verification: typecheck clean; packaged CDP flow (seeded project + session -> menu shows Remove project -> confirm -> getProjects empty, session still present, projfolder/keep.txt intact on disk). Installed /Applications/Nimbus.app asar sha256 17343b5d... matches dist. Uncommitted on top of v0.11.0 tree.

## 41. Remove folder for plain (non-project) Code sidebar folders (2026-12-15, local build, uncommitted)

Follow-up: the folder menu's Remove project only appears for saved-Project groups; plain cwd groups (e.g. a session's folder never made a project) had no removal path. Added Remove folder: hides the group via config.code.hiddenFolders (sessions stay in Recents; group excluded in CodeSidebar folders memo unless project-backed), toast explains restore path. Filter menu gained Show hidden folders (localStorage; hidden groups render dimmed with Restore folder in their menu, which clears the hidden entry). Verified packaged CDP full cycle: plain folder -> Remove folder (group gone, session kept, hiddenFolders persisted) -> Show hidden folders (group back) -> Restore folder (hiddenFolders empty).
Installed /Applications/Nimbus.app asar sha256 818517ce... matches dist. Uncommitted on top of v0.11.0 tree.

## 42. Rune/OpenCode parity pass (2026-12-17, branch feat/rune-parity, not yet built/installed)

Compared Nimbus against OpenCode (packages/core) and OpenCode Rune; commits 4ec8996 and 8340b85 plus the cleanup commit that follows them. Tests: `npm test` now 107 checks (was 37). Typecheck clean. NOT exercised in the packaged app - verify the UI items on the real profile after the next build (CDP flow per the nimbus-build-install skill).
- **Review comments** (ChangesPane/DiffView): hover a diff line -> comment; "Send to agent" puts all comments into the composer as markdown (`lib/diffComments.ts`). Comments live in module memory (survive file switches, not restarts).
- **Subagent strip** (`SubagentStrip.tsx`) above the composer: running agents with tool count/elapsed/stop, failed ones marked.
- **Durable prompt queue**: `nimbus.code.queue.<sessionId>` in localStorage; attachments >100 KB dropped; a restored queue sends after the next run ends or via "Send now".
- **Unfocused notifications** for permission / question / plan prompts (`notifyWaiting`, useAgentRun).
- **Trace export** (`agent/trace.ts`): off by default; `NIMBUS_TRACE=1` -> ~/.nimbus/traces/<runId>.jsonl, or `NIMBUS_TRACE_DIR`. Long strings truncated, data URLs never written.
- **Mod/plugin zip safety** (`mods/archive.ts`): rejects symlinks, backslash/drive paths, >20k entries, >500 MB expanded; post-extract realpath confinement. Verified on real zips.
- **Mod contract** (`shared/modContract.ts`, `MOD_API_VERSION` 1.0, additive-only) with a test that docs/MODS.md documents every event/namespace; `validateShortcuts()` test over shared/shortcuts.ts.
- **File-restoring Rewind** (`agent/checkpoints.ts`): Write/Edit/NotebookEdit save the file's pre-edit state once per user-message turn under ~/.nimbus/checkpoints/<conversationId>/<userMsgId>/; the Rewind dialog shows per-point file counts and a "Also restore edited files" checkbox (default on); restore also deletes files the agent created. Not covered: Bash side effects, artifact-library writes, SSH sessions, files >10 MB (skipped and reported). Restoring overwrites later manual edits to those files. IPC: checkpoint:pending / checkpoint:restore. Orphaned checkpoint folders (conversation gone AND untouched 14 days) are pruned at app start; an empty conversation list prunes nothing.
- **Provider retry policy** (`agent/retry.ts`, used by streamOpenAITurn/streamAnthropicTurn): up to 10 retries, 2s..10s jittered; Retry-After honored (cap 15 min); no-route failures (ENOTFOUND/EAI_AGAIN/ENETUNREACH/EHOSTUNREACH/ENETDOWN) get their own 1 h budget with <=30 s gaps; cert errors and 4xx (except 408/409/429) fail immediately; no retry after output was emitted; waits are abortable (Stop works) and heartbeat the 120 s stream-idle watchdog (`onWait` -> armIdle in loop.ts). A local server returning 500 for a bad request now takes ~80 s of retries to surface the error.
- Dropped on purpose: my own transcript find (duplicate of the window-wide Find in shell/FindBar.tsx).
- Known remaining gaps vs OpenCode/Rune: post-edit formatter, auto-updater, agent-side session-search / env-secret / wait tools, i18n, composer drafts survive restart (sessionStorage today), narrow-window layout, transcript search index.

## 43. Claude.app deep parity pass 4 + P0-P2 implementation (2026-12-18)

Deep REA dive of Claude.app 19.28495.1 (all app.asar/ion-dist JS, helpers, resources, guest FAT32 SDK image) followed by a full local parity implementation pass.

**Security / P0**
- Secrets at rest encrypted via Electron safeStorage (macOS Keychain): provider API keys, Google client secret, MCP env/headers, Google OAuth token file; legacy plaintext migrates on load/save.
- Hardened-runtime entitlements expanded (audio-input, camera, Bluetooth, location, Apple Events); Info.plist usage strings + NSUserActivityTypes (Handoff/CoreSpotlight) added; document file associations added.
- Finder Quick Action no longer depends on python3 (uses osascript/JXA).
- Added scripts/verify-release.cjs + npm run verify:release to require latest-mac.yml and referenced assets before publishing.

**Local capability / P1**
- Document ingestion: Read + attachments support PDF (PDFKit helper, page ranges), DOCX, PPTX, XLSX and EPUB via built-in OOXML/ZIP extraction; Finder-opened docs become chat attachments. Original built-in skills seeded for Word/PDF/slides/sheets/design systems.
- Global dictation HUD (Ctrl+Shift+Space): floating recorder -> local Whisper -> paste into frontmost app (needs Accessibility); Settings -> Capabilities button.
- Computer-use depth: computer_ax Accessibility-tree helper; per-app always-allow list UI; screen watch-record -> Vision OCR timeline -> reusable skill.
- Android emulator tools (android_list/start/stop/install/launch/open_url/screenshot) using SDK emulator/adb; capability toggle androidEmulator.
- Real Chrome native-messaging bridge: generated Manifest V3 extension + native host + local queue; chrome_tabs/active_tab/navigate/eval/screenshot tools; Settings -> Capabilities opens extension folder.
- Per-chat ephemeral Incognito chats (memory only; excluded from disk, Spotlight, memory/chat search); SQLite FTS5 chat index merged into SearchModal; searchFileContents backend.
- Design Systems library: import folder copy (limits), update/remove/default, injected into prompts; Settings -> Desktop app UI.
- Portable local backup export/import (sessions only / merge / import as own) + import of Claude Code CLI JSONL sessions from ~/.claude/projects.

**Polish / P2**
- Quick Entry screenshot attachment; artifact bridge NimbusArtifact.notify/openExternal capabilities; tray usage summary + Dictation HUD/Usage actions; custom output styles from ~/.nimbus/output-styles/*.md; storage cleanup planner/runner; standalone Swift/WKWebView artifact app (tray, notifications, floating window) when installed from UI; session popout window + split-view pane; experimental Code Mode RunCode tool with tools.call() (Code settings toggle, default off).

**Verification**
npm run typecheck clean; npm test ALL PASS; npm run build passes; npm run dist:app signs with Developer ID (notarization skipped without NOTARY_PROFILE/APPLE_ID credentials). Swift helpers compiled with swiftc (AX, PDF, standalone artifact app).
Known residual: notarization credentials required for Gatekeeper-ready distribution; Chrome bridge needs user to load the generated unpacked extension once.


**Build / install / push record (2026-12-18)**
- Commit d7a38b9 ("feat: Claude parity pass 4 — security, documents, device tools, artifacts, Code Mode") includes the previously uncommitted sections 40-42 as well as section 43.
- Final checks: npm run typecheck clean; npm test ALL PASS; npm run dist:app packaged signed Developer ID Application: Edward Griswold (5XKHL47YG3) (notarization skipped: no NOTARY_PROFILE/APPLE_ID credentials).
- Installed /Applications/Nimbus.app from dist/mac-arm64/Nimbus.app; xattr -cr applied; installed and dist app.asar both sha256 23124e1fb889cf88df3ba98469ae459604eda230392d6fbe4e27c16b148af993.
- Isolated-profile smoke test: installed app launched and stayed alive; only expected ECONNREFUSED for unconfigured local model endpoints.
- Pushed main, pr/sync-mod-engine and feat/rune-parity all at d7a38b9590e3dfa92cf63aa26a52afa071a17e00; working tree clean.
- Note: dist/latest-mac.yml is a stale release-build artifact and not used by dist:app; run npm run dist + npm run verify:release before publishing a GitHub release.


## 44. Release v0.12.0 (2026-12-18)

Version bump 0.11.0 -> 0.12.0 (package.json, package-lock.json, README badge) shipping section 43 and the prior sections 40-42.

- Checks: npm run typecheck clean; npm test ALL PASS; npm run dist:app signed Developer ID Application: Edward Griswold (5XKHL47YG3); notarization skipped (no NOTARY_PROFILE/APPLE_ID credentials).
- Installed /Applications/Nimbus.app version 0.12.0; app.asar sha256 4a0580cb91a3339e643313de1e7ac64d2248438b8f5521b14d50f9fce0985911 matches dist/mac-arm64/Nimbus.app; isolated smoke launch alive.
- Release assets: dist/Nimbus-0.12.0-macOS-arm64.zip (131,613,805 bytes, sha256 c3f283aaab7f588874ebd5610894087713547bb56ae7326337cbfea37249c7ee), .sha256, and electron-updater dist/latest-mac.yml (verified by scripts/verify-release.cjs).


## 45. Claude.app 19.9903.1 deep REA gap pass (2026-12-19)

Full audit of /Volumes/Storage/Claude.app (19.9903.1, app.asar sha bc01b0c6…, ion-dist.asar sha 252808c7…, helpers) against Nimbus 0.12.0, implemented as a security + capability pass. Original code only; no Anthropic assets copied.

**Security / trust**
- Renderer: main/session/Quick Entry/dictation-HUD/hidden-browser windows now use sandbox: true + webSecurity; webview attach strips preload/preferences and forces guest sandbox; navigation is restricted to the bundled app document (or dev origin); production CSP injected via electron.vite.config.ts (script-src 'self', no remote connect, object/base/form blocked); dev CSP keeps Vite HMR.
- Permissions: default session request/check handlers trust only first-party UI windows; microphone is audio-only, fullscreen is allowed for UI windows, everything else (geolocation, notifications, camera, clipboard, devices) is denied. No more callback(true) for non-media.
- Markdown: assistant HTML goes through rehype-raw + rehype-sanitize allowlist (scripts/styles/iframes/events stripped), then rehype-highlight.
- Chrome bridge: opt-in capabilities.chromeBridge (default false); startup no longer touches ~/Library/Application Support/Google/Chrome/NativeMessagingHosts; disabling removes the host manifest + bridge config; chrome_tabs/active_tab/screenshot ask once per session, chrome_navigate asks per host, chrome_eval is always-ask (never remembered); Settings → Capabilities toggle + explicit setup button.
- Computer use: Swift helper rewritten with screen-lock check, secure-input refusal for keyboard input, point hit-test/topmost-window ownership check (frontmost app or system UI), text/click count limits, permissions reporting; bundled-helper lookup supported.
- RunCode: replaced main-process Node vm with a run-scoped sandboxed Electron-as-Node guest (no require/process in the vm, parent RPC for tools.call), 120 s watchdog, 4 MB output cap, and a Seatbelt profile denying network, writes, home-dir reads, shared temp and keychains. Verified a vm-escape read of the home directory is blocked with EPERM while normal RunCode + tool calls work.
- Bash sandbox: protected credential stores (.ssh, .aws, .gnupg, .kube, .docker, .config/gh, .netrc, .npmrc, Keychains, Chrome/Firefox profiles) denied for reads unless cwd is inside them; existing write confinement + strict network deny retained.
- DXT/MCPB installs: no longer auto-install on Finder open. Extension is staged, SHA-256 + manifest preview shown in a consent modal (name/author/version/digest/servers/description), user_config fields collected (password inputs for sensitive fields), required fields validated, stable per-name MCP server id (reinstall replaces), staging copy before swap. Confirm/cancel IPC + buffered preload listener.
- Release: scripts/notarize.cjs supports NOTARY_PROFILE / API key / Apple ID and fails closed with NOTARIZE_REQUIRED=1; staples + validates + spctl-checks; scripts/verify-release.cjs now verifies Developer ID signature, stapler ticket and Gatekeeper acceptance when dist/mac-arm64/Nimbus.app exists. Entitlements trimmed: removed disable-library-validation and allow-unsigned-executable-memory.
  - External blocker: this machine has no notarization credentials, so the local build is Developer-ID signed but NOT notarized; supply credentials + NOTARIZE_REQUIRED=1 to produce a Gatekeeper-clean release.

**Capability / depth**
- browser_repl: new persistent JavaScript browser automation tool (per-agent sandboxed guest + Playwright-style API: tabs, page goto/reload/back/forward/url/title/content/evaluate/ariaSnapshot, getByRole/Text/Label/Placeholder/TestId/Alt/Title/locator, click/dblclick/hover/fill/type/press/check/selectOption/focus/blur/reads, waitForSelector/URL/Function/LoadState/Timeout, console/page errors, requests, screenshots, viewport; browser.show() surfaces the active tab in the visible Browser pane). ElectronBrowserDriver now supports multiple hidden tabs and the structured exec() backend used by browser_repl; screenshot capture returned as tool image.
- Artifact runtime: window.NimbusArtifacts injected with persistent db.collection(name) CRUD + batch + history + restore, files under artifact data/ with user permission prompt, messages.send/list/markRead (artifact → Claude), permission requests, info, download; existing ArtifactStore/NimbusArtifact remain compatible. New IPC/preload methods + ReadArtifactMessages tool (unread messages can also be read via ReadArtifact output); comments/selection bridge unchanged. ArtifactPane now uses a sandboxed iframe with the bridge instead of a webview; previews allow downloads.
- Artifact Studio: slides gained two-column/quote/section layouts, theme presets, custom font stacks, notes, presenter shortcuts/overview/print CSS; design gained line/arrow elements, text align, radius/stroke/rotation/opacity/lock/hidden, z-order helpers, layer panel, alignment, in-place text editing, undo/redo history + keyboard shortcuts (StudioHistory.ts); existing tests preserved.
- Documents: built-in skills expanded from 5 tiny prompts to rich original seed folders with stdlib Python helpers + references for docx/pptx/xlsx/pdf/design-systems (idempotent seeding, legacy upgrade only when untouched, custom skills preserved). docExtract adds DOCX tables/entities, PPTX notes + tables, XLSX sheet names/formulas/shared formulas/cells, EPUB blocks; PDF keeps PDFKit text and adds Vision OCR fallback for image-only PDFs. FilesPane adds image preview, PDF iframe with timeout/fallback, rich card for Office/EPUB files, error states, filePreview.css.
- Voice: macOS on-device Speech (SFSpeechRecognizer, on-device required, embedded usage-description plist) fallback when Whisper isn't installed; bundled helper lookup; UI labels clarify macOS Speech.
- Quick Actions / Finder services: three Automator services ("New Nimbus Code Session Here", "Send to Nimbus" with file/folder URL params, "Ask Nimbus" selected text); legacy single service removed; startup sync refreshes stale workflows; App deep links accept file/folder params; Quick Entry Option double-tap implemented via native CGEventTap helper (nimbus-hotkeys, 500 ms window) with Alt+Space fallback if Accessibility is unavailable.
- Updater: desktop.autoDownloadUpdates (default off), background download when enabled, auto-install on quit, periodic 6 h checks while running, Settings toggle.
- Backup/import: BackupBundle v2 includes artifact file trees (base64, 150 MB budget) and routines; import restores routines + artifacts for own/merge modes (v1 bundles remain compatible).
- Build helpers: scripts/build-helpers.cjs compiles nimbus-input, nimbus-hotkeys, nimbus-pdf, nimbus-ocr, nimbus-ax, nimbus-spotlight, nimbus-speech into build/helpers with embedded Info.plist for speech; electron-builder ships them under Resources/helpers; runtime services prefer bundled helpers and fall back to on-demand compile. Wired into dist:app/dist via npm run build:helpers.

**Verification (this tree)**
- npm run typecheck clean; npm test green including new sandbox hardening + Studio layout/element assertions; npm run build clean; npm run dist:app signed Developer ID (notarization skipped without credentials).
- Packaged isolated-profile CDP smoke: app boots with strict CSP, sandbox:true renderer, window.nimbus bridge alive, Code browser pane creates webview, no renderer errors.
- RunCode guest tested with mocked tool calls + sandbox escape read blocked (EPERM); browser_repl guest tested with mocked driver (persistent variables, locator calls across calls).
- Quick Actions XML validated with plutil for all three services in temp HOME.
- Not run here: real notarization (no credentials), live Chrome extension interaction, live simulator/Android devices.

**Known residuals (not claimed as done)**: full multi-pane up/down/left/right window layout + agent layout tools; deeper simulator/Android gesture/UI-inspect/build flows; bundled Office365/GitHub MCP binaries; full-UI i18n extraction/new locales; moving all file search/transcript indexing/OCR off the main process + DB-backed conversation storage; watch-record pointer/keystroke/voice review flow; live notarization.

## 46. Closing the engineering residuals (2026-12-19)

Second parity pass after section 45: closes all seven engineering residual areas. Build remains 0.13.0.

**Multipane workspace + agent layout tools**
- shared/windowLayout.ts: pure split-tree model (split top/right/bottom/left, close/focus/move pane, set session, resize ratio, sidebar collapse, serialize/parse/normalize, prune sessions); every operation returns ok/state/refusals (cannot close last pane, duplicate session, invalid session, unknown pane, max panes/depth, etc).
- CodeMode (src/components/code/index.tsx + LayoutWorkspace/LayoutPane/layoutState) now renders recursive panes with draggable dividers (pointer/keyboard/double-click reset), focus ring, pane menu (session picker, split, move, close), sidebar collapse, persisted per-window layouts, legacy nimbus:split-session support, shortcuts Cmd/Ctrl+Alt+Arrow (focus), Cmd/Ctrl+Alt+\ (split right), Cmd/Ctrl+Alt+Shift+\ (split down), Cmd/Ctrl+Alt+X (close).
- Main bridge: electron/services/windowLayout.ts + ipcLayout.ts + preload/layout.ts + src/lib/layoutApi.ts; renderer pushes snapshots, main validates writes/commands (only main windows; sessions validated against store).
- Agent tools (electron/agent/tools/layout.ts, registered): get_window_layout, open_session_in, close_split, set_sidebar_collapsed, focus_pane, move_pane; driver wired into agentHost/AgentDeps.

**Simulator / Android depth**
- iOS helper electron/helpers/nimbus-sim.swift (compiled + bundled as Resources/helpers/nimbus-sim): CGEvent tap/long-press/swipe/scroll/pinch/type/key with Simulator window bounds mapping; Vision OCR JSON with boxes; refuses when Simulator/Accessibility unavailable.
- simInteraction.ts + agent/simulator.ts: simulator_ui (screenshot+OCR+running app/appearance/status bar), simulator_gesture, simulator_list_apps, simulator_get_app_container, simulator_push, simulator_appearance, simulator_status_bar, simulator_build, simulator_build_run (xcodebuild -> install -> launch, execFile only, path checks).
- Android: adb gestures/text/keyevents, UIAutomator dump XML parser (shared/deviceUi.ts), packages/launcher, current focus, Gradle assembleDebug build/build_run, AVD images/list/create/delete (name/image validation, non-interactive avdmanager, no shell); new android_* tools; permissions.ts adds android per-device/read-only/per-action rules, AVD create/delete always ask (risky).
- SimulatorPane.tsx now has iOS/Android tabs; AndroidPane.tsx adds AVD mgmt, devices, live screenshot with tap/swipe overlay, text/key controls, UI hierarchy, build/run, install/launch/open URL; iOS pane gains tap/swipe gestures, UI OCR inspect, appearance, build/run.

**Bundled GitHub + Office 365 MCP connectors**
- connectors/github-mcp/server.mjs: dependency-free stdio JSON-RPC MCP server (13 tools: repos/code/issues/PRs/commits/files/branches/auth), token env GITHUB_TOKEN/GITHUB_PERSONAL_ACCESS_TOKEN/GH_TOKEN, configurable GITHUB_API_BASE, validation + redaction.
- connectors/office365-mcp/server.mjs: dependency-free Graph MCP server (11 tools: auth_status, sign_in_start/complete (device code flow, non-blocking), sign_out, mail list/read/send, events list/create, drive list/read text); token cache 0600 at ~/.nimbus/connectors/office365-token.json with refresh.
- electron/services/connectors.ts resolves command 'nimbus:github' / 'nimbus:office365' to process.execPath + server.mjs + ELECTRON_RUN_AS_NODE=1 (packaged Resources/connectors or dev connectors/); wired in McpManager (mcp.ts) and agentHost. mcpPresets.ts presets now use bundled connectors; Settings hint updated.
- scripts/build-connectors.cjs copies server files to build/connectors; electron-builder ships Resources/connectors.

**Full i18n**
- src/lib/i18n/catalogs.ts: 1,452 English keys across chat (136), code (691), plugins (242), mods (70), watch (133), routine (36), search (28), project/ext/templates/sidebar/settings/appearance/menu/common. Full translations for all keys in 10 locales: en, de, es, fr, it, pt (Brazil), ja, ko, ru, zh. Runtime active-locale store (setActiveLocale/getT/subscribeLocale) + useT/useLocale hook; App updates locale on config change/system languagechange.
- Extracted and wired visible static strings in chat/*, code/*, Plugins.tsx, Mods.tsx, mods/*, ConfirmDialog, and shell dialogs (NewProjectModal, RoutineDialog, ExtensionInstallModal, WatchTeachModal, SearchModal, ManageTemplates); catalog parity asserted for all 10 renderer + menu catalogs; Appearance adds the four new languages.
- Native menu mini-catalog (electron/services/i18n.ts) extended with it/pt/ko/ru.

**Main-thread offload + storage**
- Conversation storage migrated from monolithic userData/nimbus-conversations.json to per-session files conversations/<id>.json + conversations-index.json with atomic writes, serialized queue, corrupt-file recovery, one-time legacy import (backup .bak, legacy untouched), ephemeral filtering, and the empty-messages safety net. store.ts public API preserved; modsGlue reads through readConversationSync; wipe/usage updated.
- electron/services/workerPool.ts (worker_threads pool with timeouts, crash restart, termination on quit) + electron/workers/{search,doc,git}.cjs: file search, chat FTS SQLite index/query, DOCX/PPTX/XLSX/EPUB ZIP/XML extraction, gitStatus/gitDiff parsing all run off the main thread; sync/direct fallbacks retained. PDF stays in helper process; OCR remains helper process.
- IPC conversations/search handlers switched to async worker APIs; main rebuilds index async and terminates workers on before-quit. Workers shipped via Resources/workers.
- scripts/build-workers.cjs syntax-checks and mirrors workers.

**Watch-record teach flow**
- shared/watchTimeline.ts pure model: trim/clamp, filter frames/events, hidden events, coalesce typing bursts, secure redaction, patch validation, skill markdown builder, summary.
- electron/helpers/nimbus-watch.swift (compiled + bundled): CGEventTap + NSWorkspace emits NDJSON clicks/drags/moves/keys/app/window/secure markers; skips chars on secure input; emits error JSON without Accessibility.
- watchRecord.ts: recordings under userData/watch-recordings/<id>/ (frames/, events.jsonl, session.json); start/stop/status, OCR on stop (Vision helper), narration start/stop via nimbus-speech --live on-device speech, list/load/update/trim/generate-skill/discard/frame data URLs, helper/secure/narration status. IPC ipcWatch.ts + preload/watch.ts + src/lib/watchApi.ts.
- WatchTeachModal.tsx (Settings -> Desktop "Teach a workflow" row): recording start/stop + narration toggle, permission chips/settings links, recording list, frame scrub/play, trim range, event timeline with hide/restore, OCR text, voice note edit, title/description, Save/Generate skill/Discard. Legacy Capabilities "Record a skill" button now generates skill via watchGenerateSkill after stop.
- scripts/build-helpers.cjs compiles nimbus-watch and nimbus-sim too (9 bundled Swift helpers total).

**Artifact offline libraries + fonts**
- Dependencies added: chart.js, gridjs, mermaid, @fontsource-variable/{inter,jetbrains-mono,source-serif-4}. scripts/build-artifact-libs.cjs copies chart UMD, gridjs UMD + CSS + theme, mermaid minified browser bundle, 12 woff2 font files + fonts.css, compat shim, manifest with sha256 (19 files, ~3.5 MB) to build/artifact-libs; packaged at Resources/artifact-libs.
- Privileged custom scheme nimbus-artifact:// (ipcArtifactLibs.ts, registered in main.ts) serves allowlisted libs and tokenized preview documents with strict artifact CSP (shared/artifactBridgeShim.ts); ArtifactPane uses sandboxed iframe at nimbus-artifact://preview/<token>/index.html, auto-injects Chart/Grid/mermaid/fonts/bridge; NimbusArtifacts.libs/loadLibrary exposed; standalone HTML export inlines only used libs/fonts/bridge. Main app CSP allows only nimbus-artifact: additions. Agent artifact tools + prompt/tool descriptions document offline libs/fonts.
- CJS worker/doc logic and catalog remain main-process-safe; package build excludes heavy library node_modules from asar since extraResources ship built assets.

**Verification (this build)**
- npm run typecheck clean; npm test ALL PASS (includes new tests for multipane layout model, watch timeline, device UI parsing/validators, per-session conversation files migration/upsert/remove, artifact runtime injection/usage, i18n 10-locale parity + catalog size).
- node scripts/build-helpers.cjs: 9 compiled, 0 failed (nimbus-input, hotkeys, pdf, ocr, ax, spotlight, speech, watch, sim).
- node connectors/github-mcp/test.mjs: all 25 checks pass; node connectors/office365-mcp/test.mjs: all 50 checks pass; node scripts/test-watch-timeline.mjs: all pass.
- npm run dist:app EXIT 0: Developer ID signed 0.13.0 (notarization skipped — no credentials); Resources contains 9 helpers, connectors/{github-mcp,office365-mcp}, artifact-libs (19 files), workers/{doc,git,search}.cjs.
- Installed dist/mac-arm64/Nimbus.app -> /Applications/Nimbus.app; app.asar sha256 462076a128db531b15457f8387c1f4fca6ce704fa86818d59d09c7f98811154b matches.
- Packaged isolated-profile CDP smoke (HOME/userdata temp, config locale it, seeded legacy nimbus-conversations.json): Italian UI rendered, strict CSP with nimbus-artifact:, renderer --enable-sandbox (no --no-sandbox), no page exceptions; legacy conversation migrated to conversations/c1.json + conversations-index.json with legacy untouched and .bak; searchChats found legacy content via worker FTS; upsert + re-query worked; artifactLibsInfo lists chart/gridjs/mermaid + fonts; artifactStandaloneHtml produced 3.6 MB offline HTML with inlined Chart/fonts; layout bridge present; watchPermissions reports bundled helper and denied TCC; androidList reports tools=false (no SDK); watchListRecordings empty. Page errors: [].
- Packaged connector smoke with Electron-as-node: Resources/connectors/github-mcp/server.mjs initialize + tools/list -> 13 tools; office365-mcp -> 11 tools. Resources/helpers/nimbus-sim info JSON works; nimbus-watch emits structured no-accessibility error without permission.
- npm run verify:release still fails only on missing stapled notarization ticket (expected: no Apple notary credentials here; notarization external step remains).

**Remaining / not claimable here**
- Live notarization + stapling requires Apple credentials (NOTARY_PROFILE or API key / Apple ID) and NOTARIZE_REQUIRED=1 npm run dist.
- Live device/account flows not exercised on this machine: actual iOS Simulator gesture delivery (Simulator not running/Accessibility denied), Android SDK/emulator/Gradle (not installed), real microphone/Speech + Screen Recording/Accessibility watch capture, live Chrome extension + MCP connectors with real tokens/tenant, and manual UI click-through of new panes/modal (unit + packaged bridge/state smoke only).
- Existing running Nimbus process predates the replacement build: quit and reopen to load 0.13.0.

## 47. Notarized 0.13.0 build (2026-12-19)

- Fixed scripts/notarize.cjs keychain-profile flag: xcrun notarytool expects --keychain-profile (not --profile).
- NOTARY_PROFILE=nimbus-notary NOTARIZE_REQUIRED=1 npm run dist succeeded: submission ecc57fbb-c8dc-48ae-b1c1-d80dcd9c5755 Accepted; app stapled and Gatekeeper accepted (source=Notarized Developer ID).
- npm run verify:release passes (Developer ID signature, notarization ticket, Gatekeeper acceptance, latest-mac.yml + Nimbus-0.13.0-arm64-mac.zip present).
- Installed dist/mac-arm64/Nimbus.app over /Applications/Nimbus.app (0.13.0, app.asar sha256 462076a128db531b15457f8387c1f4fca6ce704fa86818d59d09c7f98811154b); spctl accepted, stapler validated, isolated smoke launched with no page errors.
## 48. Next-pass implementation: fuses, artifact runtime 2, computer depth, device setup, connectors, Watch HUD, i18n/RTL, Studio projects (2026-12-19)

All seven Suggested next pass items implemented across eight parallel lanes, integrated, tested, built, notarized and installed.

**Security / fuses**
- electron-builder applies Electron fuses via scripts/after-pack.cjs and electronFuses config: RunAsNode=disabled, EnableCookieEncryption=enabled, EnableNodeOptionsEnvironmentVariable=disabled, EnableNodeCliInspectArguments=disabled, EnableEmbeddedAsarIntegrityValidation=enabled, OnlyLoadAppFromAsar=enabled, GrantFileProtocolExtraPrivileges=disabled. Source maps are stripped and the build hard-fails if any remain in app.asar/app.asar.unpacked/Resources; verify-release verifies fuses + maps + signature/notarization/Gatekeeper.
- Production renderer served from privileged nimbus-ui://app scheme (electron/main/rendererProtocol.ts, main/windows/vite CSP updates) replacing file://. CSP retains nimbus-ui: and nimbus-artifact: only.
- ELECTRON_RUN_AS_NODE removed from runtime paths: electron/services/nodeRunner.ts runs Node scripts/MCP connectors/workflows via utilityProcess.fork in Electron (spawn fallback for plain Node); RunCode and browser_repl run under Seatbelt sandbox using system JSC (electron/agent/jscGuest.ts; persistent scope + sync RPC for browser_repl); Chrome native host rewritten as compiled Swift helper nimbus-chrome-host (Resources/helpers). DXT/imported Node servers use process.execPath marker routed through utilityProcess. 10 Swift helpers bundled.
- Verified: ELECTRON_RUN_AS_NODE=1 launch is blocked; connector over utilityProcess works (75 GitHub tools); RunCode/browser_repl JSC harness passes with sandbox probe.

**Artifact runtime Phase 2**
- New shared/artifactQuery.ts pure query/patch/sample/asset/capability helpers; artifacts service adds query/update/set/transaction/batch rollback/diff/restoreCheckpoint with quotas (50k records, 200 collections, 512KB doc, 500-op batch), blob assets under assets/ (32MB/2MB SVG/100 files/128MB, allowlist, manifest), read-only project/ list/read, per-artifact permission state/cache/reset.
- Bridge exposes Firestore-like collection().where/orderBy/limit/limitToLast/offset/search/get/onSnapshot + doc(id) get/set/update/delete/onSnapshot + db.increment/deleteField/batch/transaction/diff/restoreCheckpoint; NimbusArtifacts.sample()/window.sample streaming AI calls (prompt/turns/images/modelTier/model/effort/fast/cache/onText/signal) via main IPC using configured provider; assets.upload/list/delete with nimbus-artifact://preview/<token>/assets/<id>/<name>; projectFiles.list/read; permissions.request/state/list/manage for camera, microphone, geolocation, midi, speech, screenshare, motion, notifications. ArtifactPane iframe allow attributes added; main session permission handler gates artifact preview origins by recorded per-artifact grants (ArtifactPane registers preview with artifactId).
- Verified in packaged app: artifact create -> DB set/query (where/orderBy) -> asset upload/list -> project files write/list/read all succeed; tests/artifactRuntime.mjs (55 checks) + tests/artifactRuntimeService.mjs (37 checks) pass.

**Computer-use depth/safety**
- computerSwift helper v2: preflight JSON, screens/windows/apps, clipboard read/write (NSPasteboard), mouse-down/up, hold combos, region/display/window capture with zoom, app activate; 1Password family/approval-window detection and focused secure-field (AXSecureTextField) detection blocks typing/click/drag/scroll/activation/capture; stale helper detected via version ping and recompiled.
- axSwift v2: ping, tree (optional app targeting, richer nodes), action press/focus/setvalue with selector scoring and secure-field refusal.
- Driver/tools add clipboard, mouse-down/up, hold_key, batch (validated 1-40 steps, stops on error), screens, capture (image), apps/activate, app_ax/click/type/key/screenshot; computer_* permission summaries updated; 21 tools wired.
- Verified: both Swift helpers compile; live helper preflight/screens/clipboard/capture/zoom/apps work; 53-assertion harness passes. Live AX input not exercised (Accessibility denied in this shell).

**Device setup**
- iOS: optional idb/idb_companion bridge (discovery, ui describe/tap/swipe/text/key, screenshot) preferred with nimbus-sim helper fallback; bridge status surfaced; structured simulator_ui_tree + simulator_tap_element tools; simctl runtime/device-type listing, create/delete/reset device with validation; SimulatorPane create/delete UI, hardware buttons (rotate-right/screenshot added).
- Android: new electron/services/androidSetup.ts: SDK detection, Google repository XML manifest parser, streaming download + SHA-1/SHA-256 verification, safe ZIP extraction, license acceptance writer, sdkmanager install flow (cmdline-tools/platform-tools/emulator/system image), adb SHA-256 verification + recorded setup record, progress events. Physical devices filtered/rejected (emulators only); androidResetAvd; AndroidPane SDK setup panel with license consent/progress/system image select/ADB badge; tools android_sdk_status/android_setup/android_sdk_install/android_avd_reset; existing AVD create/delete/reset UI.
- Verified: 69-assertion device harness (manifest/checksum/mock HTTP/zip guard/fake sdkmanager install/adb verify/idb parser/live simctl create-list-delete/tool names) passes; this Mac has Xcode simctl (iOS 27 runtime) but idb absent and no Android SDK/emulator installed (setup flow tested via fixtures/mock; real SDK download/emulator not run).

**Connectors expansion**
- GitHub MCP: 75 tools across core/repos/issues/pull_requests/actions/releases/gists/notifications/discussions/projects/security/users; toolsets filtering (GITHUB_TOOLSETS), read-only mode (GITHUB_READ_ONLY hides/denies 26 mutating tools), lockdown repo (GITHUB_LOCKDOWN), token resolution env -> 0600 OAuth cache -> gh auth token fallback, optional OAuth device flow, confirm:false cancellation, 401 reconnect guidance, token redaction; test.mjs 73 checks pass.
- Office365 MCP: 53 tools (legacy 11 + 42): mail folders/search/attachments/drafts/reply/forward/move/delete, calendar/meeting times, contacts, Teams chats/channels/messages, SharePoint/OneDrive, Excel worksheets/ranges, Word/PowerPoint/OneNote text extraction (local zip/XML), Planner; confirm:false; reconnect guidance; core.mjs shared Graph client; test.mjs 104 checks pass.
- connectors.ts adds capability catalog/health helpers and updated presets/blurbs/env templates; build-connectors copies 14 files.

**Watch HUD/pill**
- electron/services/watchHud.ts creates 340x88 frameless transparent always-on-top non-activating panel window (preloadPath + renderer view=watch-hud), showInactive, positions/clamps on displays, workspaces/fullscreen, display change handling; auto-shows on watch:start, hides on stop/discard; review opens main settings desktop.
- src/components/shell/WatchHud.tsx + watch-hud.css: pulsing record dot, elapsed timer, frame/event counts, secure-input/helper warnings, 3s frame warning, 15-min warning/30-min limit prompt, mic narration toggle, Start/Done/Discard/Review/Hide actions with processing/error states; App.tsx renders HUD route; preload/watch.ts + watchApi.ts add hud methods.
- Verified in packaged app: watchHudShow creates second renderer target nimbus-ui://app/index.html?view=watch-hud, sandboxed (--enable-sandbox), zero page errors; HUD state transitions false->true.

**i18n completion / RTL**
- Extracted remaining hardcoded settings/shell/common strings: en catalog now 2,415 keys (+963); existing 10 locales inherit via merge-over-en; Settings pages (Account/AlwaysAllow/Appearance/Capabilities/Code/Desktop/Notifications/Plugins/Privacy/Providers/Shortcuts/Usage/Wellbeing/YourNimbus), shell (Explore/FindBar/Library/NewProjectModal/QuickEntry/Sidebar/TitleBar), common components localized; module-level label arrays converted to keyed tables. scripts/test-i18n-coverage.mjs AST scanner: 0 remaining at lane completion (37 new hardcoded strings later added in parallel device setup UI AndroidPane/SimulatorPane remain to extract).
- RTL: RTL_LOCALES ar/he/fa/ur, localeDirection/applyDocumentLocale (lang+dir); src/styles/rtl.css logical/mirrored overrides imported in main.tsx; App.tsx locale effect applies document locale.
- Note: new locale codes themselves (ar/he/etc.) and translations for newly extracted keys in the 10 locales are follow-up; keys currently fall back to English.
- tests/run.mjs still ALL PASS (catalog parity across 10 locales); npm typecheck clean.

**Design & Slides appifact project format**
- shared/artifactStudio.ts adds slides sections/faces/designSystems/title + slidesDeckCss and design pages/notes/title/designSystems/board page/notes/expand/paper/is_interactive/prototype links; renderer/parsers support page tabs, prototype hotspots/navigation; project format: project/deck.json v5 + project/deck.css + project/slides/<id>.html (speaker notes aside) and project/canvas.json v3 + canvas.css + project/boards/<id>.dc.html; pure slidesToProjectFiles/FromProjectFiles, designToProjectFiles/FromProjectFiles, projectManifest/renderProjectFiles/parseProjectFiles/buildProjectBundle/exportProjectBundle/importProjectBundle.
- electron/services/artifactProjects.ts writes/reads/<artifact>/project with allowlist/traversal guards; electron/main/ipcProjectFiles.ts + preload/projectFiles.ts + src/lib/projectFilesApi.ts; Studio slides/design UI adds section/outline, pages, board notes, prototype-link editor/markers, Export/Import project .nimbus-project.json bundle and save-time project sync.
- scripts/test-studio-project.mjs 41 checks pass; packaged smoke: artifactProjectFilesWrite/List/Read roundtrip works.

**Build / release verification (this tree)**
- npm run typecheck clean; npm test ALL PASS; connector tests 73 + 104 pass; artifact tests 55 + 37 pass; studio project 41 pass; watch timeline pass; build-helpers 10/10 (including nimbus-chrome-host); build-connectors 14 files.
- NOTARIZE_REQUIRED=1 NOTARY_PROFILE=nimbus-notary npm run dist EXIT 0: submission 7dbf2498-451d-4bb2-b713-f44017d95168 Accepted; app stapled/Gatekeeper accepted; verify:release passes including fuses + no source maps + notarization + feed/assets.
- Installed dist/mac-arm64/Nimbus.app over /Applications/Nimbus.app; app.asar sha256 3cc9c54a5276a27a0eb10439b6d6cb8371cf237dd613a636d13dd86774000b0f; version 0.13.0.
- Packaged smoke: nimbus-ui://app/index.html, CSP active, renderer --enable-sandbox (2 renderers incl HUD), new preload APIs present, watch HUD target opens, artifact DB/asset/project APIs work, no page exceptions.

**Remaining after this pass**
- 37 new hardcoded strings in device setup UI (AndroidPane/SimulatorPane) need extraction; new keys added in this pass fall back to English in non-English locales, and new RTL/extra locales (ar/he/nl/pl/tr/uk/etc.) plus their translations remain follow-up.
- Live verification still unavailable on this machine for: Android SDK download/sdkmanager/emulator/AVD boot, real idb-backed simulator AX/gestures (idb not installed; no Simulator running/Accessibility), real Accessibility-driven computer AX actions, live provider sample()/artifact AI call with configured model, real Chrome extension/native host flow, real GitHub/Office365 accounts.
- Source built with connectors.ts comment/env cleanup after notarized build (no functional difference; installed asar hash above is the verified build).
## 49. Final follow-up: full translations/16 locales, live verification, v0.14.0 release (2026-12-19)

**i18n completion**
- Extracted the remaining 37 device-setup strings (AndroidPane/SimulatorPane); scripts/test-i18n-coverage.mjs reports 0 remaining hardcoded strings in 0 files (85 scanned).
- Added six locale codes: ar (Arabic), he (Hebrew), nl (Dutch), pl (Polish), tr (Turkish), uk (Ukrainian) -> 16 locales total. All 2,478 English keys translated for the six new locales and the newly extracted keys translated for the existing nine non-English locales (0 placeholder mismatches; 3 plural-suffix keys left English: settings.alwaysAllow.pluralSuffix for ko/tr/uk where "s" is harmless/no-op).
- Native labels added to Appearance; RTL metadata/CSS applies to ar/he; menuCatalogs in electron/services/i18n.ts updated with translated menu entries for new locales; catalog/menu parity tests pass for all 16.
- Package version bumped to 0.14.0 (package.json/package-lock, README badges).

**Keychain popup fix**
- Electron safeStorage was invoked during isolated smoke tests that used a temporary HOME lacking a login keychain, triggering the macOS "A keychain cannot be found to store 'nimbus key'" prompt (unrelated to the nimbus-notary notarytool profile). Added safeStorageUsable() guard in store.ts (and google.ts) that checks for a real login keychain before safeStorage; smoke tests no longer use a temporary HOME.

**Device detection**
- Android SDK detection now also checks Homebrew cask paths (/opt/homebrew/share/android-commandlinetools, /usr/local/..., android-sdk paths) with source label homebrew-cask; installed build auto-detects the Homebrew SDK without ANDROID_HOME.

**Live verification completed on this machine**
- Android: installed Android SDK command-line tools, platform-tools, emulator 37.3.10, system-images;android-35;google_apis;arm64-v8a; created AVD nimbus_live and booted headless (Android 15, 1080x2400). Packaged Nimbus (0.14.0) with real HOME + isolated user-data-dir reported androidSdkStatus ready via homebrew-cask, listed nimbus_live/emulator-5554, captured full PNG screenshot (1.8 MB data URL), executed androidTap, androidSwipe, androidText, androidKeyevent HOME, androidUiHierarchy (32 nodes, 2214-char tree, focus launcher activity), androidFocus. All succeeded with 0 page errors.
- iOS Simulator: booted iPhone 17 (iOS 27.0); packaged app listed 11 devices, runtimes, captured screenshot, Vision OCR/UI tree (17 elements). Installed idb_companion 1.7.8 (facebook/fb tap) + fb-idb in temp venv; packaged app detected idb (bridge=idb, connected), ran idb AX describe-all (idb-ax, 14 elements), idb tap/swipe/type all succeeded live. simKey still fell back to nimbus-sim helper and refused because Accessibility permission is not granted to this shell/app (TCC cannot be granted programmatically).
- GitHub connector live via gh auth token (read-only): get_authenticated_user returned Foscoe63; search_repositories returned 987 results (read-only tool list 49 tools); list_notifications returned 3 notifications.
- Artifact sample() live end-to-end against a local OpenAI-compatible mock provider configured in isolated Nimbus: streamed "Hello from mock artifact AI" with delta events + done(0 errors), verifying provider resolution, SSE streaming, event delivery and IPC path. No real external model/API key is configured on this machine.
- Watch HUD live: watchHudShow creates the second nimbus-ui://app/index.html?view=watch-hud renderer target (sandboxed) with 0 page errors.
- Packaged smoke (0.14.0): Arabic locale applied (html lang=ar, dir=rtl, Arabic sidebar strings, computed direction rtl), no keychain dialogs/errors, CSP active, renderer --enable-sandbox, artifact runtime/project APIs present.

**Remaining external blockers (cannot be completed without user/third-party context)**
- real Chrome extension flow: no Chrome/Chromium browser is installed on this machine.
- real Office365 Graph calls: no Microsoft tenant/client credentials or signed-in account; mock tests (104 checks) cover the server.
- real computer-use AX click/tree actions: Accessibility TCC permission is not granted to this environment (helper correctly refuses); safe to grant manually in System Settings > Privacy & Security > Accessibility.
- real external LLM provider sample(): no local model server or API key configured; verified with a local OpenAI-compatible mock provider through Nimbus's real provider path.

**v0.14.0 build/release**
- NOTARIZE_REQUIRED=1 NOTARY_PROFILE=nimbus-notary npm run dist: submission a1717100-24f1-4fc9-bfaa-7ceaf563ed1a Accepted; stapled; Gatekeeper accepted.
- verify:release passes fuses + no source maps + signature + notarization + feed/assets.
- Installed dist/mac-arm64/Nimbus.app over /Applications/Nimbus.app (0.14.0; app.asar sha256 5b34076ce9f8042d0c8ea778d9f19faa36ee23328d96d3facaa43a602564d6e8); 10 helpers bundled.
- GitHub release v0.14.0 published as latest with Nimbus-0.14.0-arm64-mac.zip, blockmap, latest-mac.yml, sha256.
## 50. Multi-agent orchestration deep pass vs Claude.app (v0.15.0, 2026-12-19)

**Reference inspection (REA + static artifacts)**
- REA opened /Volumes/Storage/Claude.app (Claude Desktop 19.9903.1, bundle id com.anthropic.claudefordesktop) app.asar: `inspect_artifact` summary evidence ev_bc99be322c6eeedad43fc8e004259f8dfd0862a5790751d1a0d29d58b0472344 (9 unpacked-companion integrity contradictions recorded via record-and-continue; archive sha256 bc01b0c6…ee33). `analyze_javascript_application` on .vite/build/index.chunk-CFaRyoU4.js: evidence ev_70e643eb53a7af6fda3d7129e6efa6c89313ca1aa5ee2d835e8151c76693f85a (parent ev_96d4e52affec98caadc434a910d95b1ad8fbb8d5bd15a48e00b0bebf9a2f5295). Claude's native agent engine binary is not shipped in app.asar; bundled SDK wrapper (claude-agent-sdk 0.3.345 / Claude Code 2.1.x), tool name lists, renderer/UI chunks (ion-dist.asar) and side-session prompt templates were inspected statically.
- Reference features found:
  * Claude Code Agent tool (alias Task): subagent_type, name, team_name, run_in_background, mode, isolation, model, effort; background task types local_agent/remote_agent/local_workflow/local_bash/in_process_teammate; queued/running/done/failed/stopped states; task_notification/task_progress events; UI background-tasks pane with Stop all, View workflow, phases, agent counts/token projections.
  * Teams: teammates are addressable agents sharing a task board (TaskCreate/TaskUpdate owner/blocks/blockedBy/TaskGet/TaskList/TaskStop) and mailbox; SendMessage to named agents/sessions; ListAgents; SubagentHandback; TeammateIdle hook; teammateMode default in-process (auto/tmux/iterm2 alternatives); crossSessionInbound policy.
  * Dynamic Workflows: setting `claude-code.dynamicWorkflows` defaults to TRUE (stores Claude Code enableWorkflows, policy disableWorkflows); Workflow tool with phases/parallel agents; explicit approval "Allow Claude to run a dynamic workflow?"; background workflows; Stop workflow; phase/agent status cards; history.
  * Desktop side sessions: mcp__ccd_session__start_session / hand_off_to_session create real linked child Code sessions (initiation offer/user_asked/own_initiative, fresh/fork context, worktree isolation, names, linked family notes, auto <side-sessions-event> continuation, notes quoting child report, cross-session SendMessage, list_sessions linked:true, worktree merge rules, shared notes folders). Also agent-action hook types (start an agent after a tool call/subagent finishes).
- Gaps found in Nimbus before this pass: dynamicWorkflows defaulted false (reference true); Workflow.parallel() was serialized because the parent awaited spawnAgent inside the stdout line loop; Workflow agents were not linked to the Workflow call in the UI (orphan cards vanished when done); Agent handles used ag_ ids instead of tool-call ids so UI linking relied on duplicate-prone description matching; nested fork agents could deadlock the 4-slot limiter; foreground Workflow/Agent stop buttons did nothing; Workflow had no approval prompt, no background mode, no phase/card UI, no journal-resume proof; Workflow could crash with EPIPE if the child died while an agent result was written; TaskUpdate fired TaskCompleted on repeat completions.

**Implemented**
- shared/defaults.ts: dynamicWorkflows default true (matches reference default).
- Workflow tool rewrite (electron/agent/tools/workflow.ts + workflowRunner.ts): concurrent agent request dispatch (parallel() truly runs agents concurrently), workflow-scoped AbortController with stopCallbacks, EPIPE-safe child pipes, phases streamed as workflow_phase events, agent phase+callId tagging, journal resume (resumeFromRunId, cached agents emit cards with zero provider calls), run_in_background mode with a tracked background BgTask (TaskGet/TaskStop), workflow_done event/result delivery into the parent on a later turn, root loop waits on background workflows, and a manual-mode permission prompt for running a dynamic workflow (always-allow memo supported; bypass allows).
- Agent linking/concurrency: Agent tool passes tool-call id as agent id; handles carry callId/phase/team; subagent_start carries callId/team/phase; nested fork events recursively surface in useAgentRun; Transcript linkAgents links both Agent and Workflow calls (including persisted __subs snapshots and phases); AgentCard shows @name/team/phase; button stop works for foreground and background agents via AgentHost.stopTask handle/stopCallbacks lookup; nested limiter + MAX_AGENT_DEPTH=2 prevents fork-nesting deadlocks/recursion.
- Task board/teams: fixed TaskUpdate completion transition; prompt guidance for creating/assigning shared tasks (owner, blockedBy) and named teammates; child prompt carries teammate identity and shared task-list instructions; SendMessage to main/teammates/resume verified; ListAgents shows team/status; SubagentStrip shows a Stop all action; WorkflowCard UI (new src/components/code/WorkflowCard.tsx + code.css) renders workflow phases, nested AgentCards, progress (done/total, duration, tokens), background badge, stop button, and result; phase/status snapshots persist on the Workflow tool call across reloads.
- i18n: 6 new keys (5 workflow + code.subagent.stopAll) translated across all 16 locales (2,484 en keys, 0 hardcoded UI strings, 86 files scanned).

**Verification**
- `npm run typecheck` (node + web): pass.
- `npm test`: tests/run.mjs 237/237 PASS; new tests/agentTeam.mjs 37/37 PASS (local scripted OpenAI-compatible mock provider, real agent loop + subprocess Workflow runner): default dynamicWorkflows true; two general-purpose Agent calls in one turn concurrently (max provider concurrency >=2, both tool results, ids = call ids); Workflow parallel() concurrent (tool ~595ms for two 500ms agents) with phase order and callId/phase events; Workflow journal resume with zero new child calls; background Workflow returns task id, emits workflow_done, root waits and receives result, TaskStop stops it (status stopped); background Agent result delivered on later turn; fork spawns nested Explore agent and reports back; SendMessage teammate->main delivered, finished teammate resumed and reported; teammate name/team + shared task owner via TaskUpdate + ListAgents + TaskList; Workflow/Agent foreground stop aborts quickly and recovers; permission policy asks for Workflow, remembered allows, bypass allows.
- i18n coverage scanner: 0 remaining hardcoded UI strings in 0 files (86 scanned).
- Packaged UI smoke (installed /Applications/Nimbus.app 0.15.0, real HOME + isolated --user-data-dir, seeded Code conversation): WorkflowCard rendered with phases Plan/Review, 2 nested AgentCards showing @name/team/phase, result text, plus the standalone AgentCard; 0 page errors; renderer sandboxed.
- Release: submission 584cb5a7-3ae9-46a9-91eb-aade0e854f8b Accepted; stapled; Gatekeeper accepted; verify:release OK (fuses, no source maps, Developer ID/notarization/Gatekeeper, feed assets). app.asar sha256 7b5e3667e6bb96260d0c47102cf7ab13b1d75d0587babde21392659f8c2404b9; zip sha256 954e701bf8da784e5049c1265c1dcc8cf1a571e51d2e8b96c12ee44f0b068135. Installed /Applications/Nimbus.app 0.15.0; GitHub release v0.15.0 published as latest with zip/blockmap/latest-mac.yml/sha256.
## 51. Closing remaining Claude.app gaps: linked side sessions + cross-session tools + hook action types (v0.16.0, 2026-12-19)

**Linked side sessions (real Code sessions)**
- shared/types.ts: Conversation gains startedBy, linkedName, sideSession, sideState, sideRunId, sideResult, sideWakeParent, sideCreatedAt, sideEndedAt; SideSessionEventPayload added; HookConfig gains action types.
- electron/agent/sideTranscript.ts: SideTranscript pure reducer (text/thinking/tool_call merging per turn, warn/error notices, finalReport) + sideUserMessage/buildSideSessionInstructions helpers (unit-tested).
- electron/services/sideSessions.ts: main-process manager bound to AgentHost. startSideSession creates a linked Code Conversation (fresh or forked history, background >=80 char validation in tool, title/linked short name unique, depth cap 3, worktree isolation by default in git repos via gitCreateWorktree with branch <prefix>/side-<name>, shared checkout with use_worktree:false, auto permission mode by default, approval-needed actions denied via overrides, bypass only if parent/app allows). Runs the child headlessly through AgentHost.start(req, emit, overrides), persists transcript/tool calls/status via SideTranscript + throttled upsertConversation + conversations:changed broadcasts. Finalize writes sideState/sideResult/status, notifies, builds <side-sessions-event> note, injects into a live parent's inbox or broadcasts side-session:event for idle renderer auto-continuation (fallback note persisted when no main window). Resume of an idle side session via send_message runs headlessly in main and reports back to its parent. initSideSessions marks stale running side sessions stopped after app restart.
- Tools (electron/agent/tools/sessions.ts, registered in tools/index.ts): start_session, hand_off_to_session, list_sessions, read_transcript, get_session, send_message, stop_session (root, Code sessions only; deps.sideSessions host). Arg validation mirrors reference basics (title/prompt/initiation, fresh background rule, worktree/model/effort/name/permission_mode/wake_when_done). list/read/get read-only; start/hand-off/send/stop ask in manual mode (remembered keys allowed; auto allows) via permissions.ts. SendMessage falls back to linked session ids/names when no in-run agent matches.
- Renderer: App subscribes onSideSessionEvent (preload + types); useAgentRun.handleSideSessionEvent appends a visible side-note message (rendered as a notice by Transcript, sent to the model as a user-side message) and auto-continues an idle parent (launch), injects via agentSend when a run is already active but not live in main, or respects wakeParent false. CodeSidebar nests side sessions under their parent, shows GitFork marker + tooltip "Started from ..." and @linkedName; SessionView shows a linked badge; sideBusy state shows the stop control and uses new api.abortAgent(sideRunId); recoverInterrupted skips running side sessions. ToolLine summaries/icons added for the new tools.
- i18n: 4 new keys x 16 locales for linked sidebar/badges (total en keys later 2503 after hook keys).

**Hook action types**
- HookConfig supports type command | agent | prompt | http | mcp_tool plus url/method/headers/body, tool/arguments, prompt/system/model, agentType/agentName/description/background. hooks.ts rewrites runHooks to dispatch each action fail-open (command shell with JSON payload, HTTP fetch with timeout + reply JSON parsing, agent/prompt/mcp via HookRuntime; renderHookTemplate supports {{event}}, {{tool_name}}, {{agent_name}}, {{description}}, {{tool_result}}, {{summary}}, {{prompt}}, {{cwd}}, {{session_id}}, {{run_id}}, {{agent_type}}, {{json}}, {{tool_input}}). hookActions.ts builds the runtime bound to an AgentInstance (spawnAgent background/foreground, oneShot prompt, mcp.call with templated args) and registers via registerHookRuntimeFactory; hookPayloadBase attaches runtime on an enumerable symbol so spread payloads keep it and JSON stdin/http ignores it. run.ts imports hookActions side-effect.
- Settings > Code hooks editor: type Select with conditional fields (command; agent type+prompt; prompt; URL; connector tool) and row badges/summaries; hook action description key added; claudeImport.convertHooks maps Claude action hooks too.

**Verification**
- npm run typecheck pass; tests/run.mjs 237/237 pass; tests/agentTeam.mjs 53/53 pass (side transcript reducer, prompt helpers, session tool validation/routing with stub host, permissions for session tools, agent hook PostToolUse spawning a background subagent and delivering its result, hook template rendering).
- Live Electron + scripted OpenAI-compatible mock provider test (dev launch, real renderer UI driven via CDP): start_session created a side conversation with worktree branch nimbus/side-worker; headless child produced WORKER_REPORT; parent got side-sessions-event note and auto-continued; list_sessions + read_transcript returned linked family and report; send_message resumed idle worker headlessly and its FOLLOWUP_REPORT came back to auto-continue the parent again; hand_off_to_session created a forked session sharing the checkout and its report auto-continued the parent; sidebar nested both sessions with linked icons/@names; side session view showed linked badge and transcript; 0 renderer exceptions.
- Cloud/VM runner infrastructure remains external Claude-specific infrastructure (no local equivalent); Nimbus runs side sessions in-process/headlessly with local git worktrees.

**Release**
- NOTARIZE_REQUIRED=1 NOTARY_PROFILE=nimbus-notary npm run dist: submission a2eab917-10ee-4b4e-946b-97510f97f281 Accepted; stapled; Gatekeeper accepted; verify:release OK (fuses, no source maps, Developer ID/notarization/Gatekeeper, feed/assets).
- Installed /Applications/Nimbus.app 0.16.0; app.asar sha256 490ecb7be2207220fb760c66a3f58be1e59e0dc2017bb0fbe9e830715432a6cd; zip sha256 76e582befc2e6776aabb5a04c4674d04e878d4497ffdcb68a22d6d5125878f7c.
- Packaged installed-app live side-session test (same mock flow): 17/17 assertions pass (start_session/worktree/sidebar/auto-continue/list_sessions/read_transcript/send_message resume+report/hand_off fork/handoff auto-continue/nesting/0 renderer errors).
- GitHub release v0.16.0 published as latest with zip, blockmap, latest-mac.yml, sha256.

## 52. Built-in Local MLX model provider (2026-12-20)

**Reference inspection (GrizzyCode)**
- Studied GrizzyCode's built-in Local MLX provider: src/main/mlx.js (private userData/mlx-runtime Python venv, latest mlx-lm via uv or Python, persistent mlx_lm.server, Hugging Face search/download, runtime/location IPC), src/main/mlx-models.js (model bundle scanning in GrizzyCode/GrizzyBot/HF cache/LM Studio folders, safetensors MLX format check, path/id resolution), providerdefs/providers (localmlx OpenAI-type provider with `mlx://in-process` base URL), llm.js streamMLX (resolves local model path, ensures server, reuses OpenAI streaming), and the Settings provider panel (install runtime, storage folder, extra scan folders, HF search + download progress).
- Made current: latest mlx-lm on PyPI is 0.32.2 (requires Python >=3.11, mlx 0.33.0). GrizzyCode's `python -m mlx_lm.server` is deprecated in current mlx-lm; Nimbus uses the venv's `mlx_lm.server` entry point (fallback `python -m mlx_lm server`), requires Python >=3.11 / uv --python 3.12, runs `pip install -U mlx-lm` for the latest version, and starts the server with `--max-tokens 8192` (new server default is 512). mlx_lm.server loads the `model` field of each request as a path/repo, so Nimbus sends the resolved local bundle path for MLX requests.

**Implemented**
- shared/types.ts + shared/defaults.ts: `localmlx` provider config (`baseURL: 'mlx://in-process'`, enabled by default), `mlx` config `{ modelsDir, extraFolders }`, and MlxModelInfo/MlxScanReport/MlxLocations/MlxStatusInfo/MlxProgress/MlxSearchResult/MlxDownloadResult IPC types.
- electron/services/mlxModels.ts (pure Node, unit-tested): recursive MLX model bundle scanner (Nimbus MLXModels first, then GrizzyCode/GrizzyBot MLXModels, Hugging Face cache snapshots, LM Studio folders, custom folders); validates config/tokenizer/safetensors and sharded index completeness; MLX format detection (folder/path or safetensors `__metadata__.format === 'mlx'`); dedupes model ids (highest-priority root wins), computes sizes/summaries, resolves ids (case-insensitive) or absolute/~ paths.
- electron/services/mlx.ts: private `<userData>/mlx-runtime/venv` created via uv (or system Python >=3.11 fallback), installs/updates latest mlx-lm, reports status/version (`mlx-lm X is ready`), and manages one persistent `mlx_lm.server` per selected model (free localhost port, /health readiness polling, kept log tail, exit/error handling, safe restart on model change/crash, SIGTERM on app quit and process exit). Hugging Face Hub search (mlx-community, by downloads) and snapshot_download into the configured MLXModels folder with progress polling; optional HF_TOKEN/HUGGING_FACE_HUB_TOKEN env auth. `resolveMlxTarget(model, baseURL, signal)` returns `{ baseURL, model: localBundlePath }`.
- Provider wiring: registry.ts adds Local MLX provider, listModels returns scanned MLX ids, check verifies runtime + models, streamChat routes mlx:// through resolveMlxTarget then chatOpenAI; electron/agent/llm.ts resolves MLX inside streamOpenAITurn retries (so agent turns, oneshot calls, compaction, web answers, artifact sample, routines, mods all work); electron/agent/loop.ts pre-resolves MLX before arming the 120s idle watchdog so model loading does not trip it. appConfig.applySideEffects configures the mlx service from app userData and live config; main.ts stops the server on before-quit; modsGlue fallback includes localmlx.
- IPC/preload: mlx:status, mlx:locations (patch storage/extra folders via updateConfig, returns locations+models), mlx:search, mlx:install (forced update/latest), mlx:download, and mlx:progress events broadcast to windows. Preload exposes mlxStatus/mlxLocations/mlxSearch/mlxDownload/mlxInstall/onMlxProgress and typed NimbusApi.
- Renderer UI: Local MLX provider card in Settings → Providers (new src/components/settings/pages/MlxPanel.tsx + settings.css classes): runtime status/version dot, Install runtime / Update runtime button with progress message, model storage path with Choose…/Use default, extra scan folders with Add folder…/Remove/Rescan and found models summary, Hugging Face search input with results list + Download buttons and live progress bar (size/percent); hides Base URL/API key for Local MLX; model dropdown populated from scanned models. Renderer provider registry updated; App.tsx reloads models when MLX folders change; Settings rail search index includes local mlx/hugging face; i18n: 31 new keys translated across all 16 locales (2,534 English keys, 0 hardcoded strings in 87 files).

**Verification**
- npm run typecheck (node + web): pass. npm test: tests/run.mjs 250/250 PASS (13 new MLX scan/resolve/shard/HF-cache tests); tests/agentTeam.mjs 53/53 PASS. i18n coverage scanner: 0 hardcoded UI strings (87 files). npm run build: clean.
- Real runtime proof (isolated temp userData, compiled service): ensureMlxRuntime installed mlx-lm 0.32.2 with mlx 0.33.0 in ~/.../mlx-runtime/venv; `mlx_lm.server --help` works; downloadMlxModel downloaded SmolLM-135M-Instruct-4bit and Qwen2.5-0.5B-Instruct-4bit from Hugging Face; scan found them; registry.listModels/check/streamChat succeeded with real model text; streamOpenAITurn passed tool schemas and server's tool parser ran (0.5B produced malformed tool JSON in its chat template, server warned as expected). Found and fixed the mlx_lm.server request-model path requirement during this test.
- Live dev Electron + CDP in isolated HOME/userData: Local MLX card rendered correctly (screenshot checked), Install runtime reached "Ready · mlx-lm 0.32.2" in 6s, HF search returned mlx-community results, download of Qwen2.5-0.5B-Instruct-4bit completed with progress (Found 1, Downloaded ✓), Test connection = Connected, selecting the model + sending a Chat message produced a persisted assistant reply "Hello from MLX! How can I assist you today?" (conversation providerId localmlx, model Qwen2.5-0.5B-Instruct-4bit); quitting the app terminated the mlx_lm.server child process.
- Build/install: `npm run dist:app` built Developer-ID-signed (not notarized; no notary credentials in env) dist/mac-arm64/Nimbus.app; copied to /Applications/Nimbus.app with xattr cleared; app.asar sha256 76f673034d60a3a18afcfec5f013f44c434b9ac13f4e2857dfae01e0d1d204d0 matches between dist and installed; codesign --verify --deep --strict passed (Authority Developer ID Application: Edward Griswold (5XKHL47YG3), hardened runtime). Installed app CDP smoke in isolated HOME: Providers → Local MLX card rendered, Install runtime reached "Ready · mlx-lm 0.32.2" in 7s; quit left no stray server process.

**Fix (2026-12-20): Settings → Mods → Show folder for native mods**
- `mods:reveal` always called `shell.showItemInFolder(<root>/.claude-plugin/plugin.json)`, which does not exist for native Nimbus mods (they keep `plugin.json` at the mod root), so clicking Show folder did nothing. It now picks the existing manifest by source (native root `plugin.json` first; legacy `.claude-plugin/plugin.json` first) and falls back to opening the mod root folder if no manifest is found; the Mods page surfaces any returned error. Typecheck pass; tests/run.mjs + tests/agentTeam.mjs pass. Rebuilt/installed via `npm run dist:app`: /Applications/Nimbus.app app.asar sha256 7010d6600c2329e449a5219b65432b7c084056d1d80b0294548aa8ad7f09b30d (Developer-ID signed, not notarized).

## 53. Mods deep dive — all 17 installed mods working (2026-12-20)

**Findings**
- Settings → Mods only showed 6 mods: 11 installed mods in ~/.nimbus/mods (brain-dump, cache-clock, chat-inventory, effort-optimizer, input-router, model-router, replay-theater, savings-proof, savvy-progress, screen-share, skins) had hooks/types but no plugin.json anywhere (their manifests were lost, likely in the earlier ~/.claude removal / partial copy), so host.inspectRoot rejected them. Restored `.claude-plugin/plugin.json` for each from matching local source copies: /Volumes/Storage/Projects/MacClean/.claude/plugins/<name> (brain-dump, cache-clock, chat-inventory, replay-theater, screen-share), /Volumes/Storage/Downloads/Plugins/token-saving-mods/plugins/<name> (effort-optimizer, input-router, model-router, savings-proof), upstream johnnyvizz/claude-kit savvy-progress 1.2.1 (local register.tsx hash identical), and upstream hellosverre/claude-skins 0.5.16 (skins). All 17 now validate.
- The seeded /mods switchboard mod (migrated native form) only read `<dir>/plugin.json`, so it omitted every legacy-layout mod from its pane; fixed manifest lookup to try root `plugin.json` then `.claude-plugin/plugin.json` using migration-safe string construction (so the legacy seed keeps both attempts after migration). Updated both electron/mods-seed/mods/hooks/register.tsx and the installed ~/.nimbus/mods/mods/hooks/register.tsx.
- Legacy mods wrote to real ~/.claude paths: `process.run(['mkdir','-p',~/.claude/mods])` created ~/.claude/mods because exact CC_MODS wasn't mapped; ~/.claude/mods-state (chat-inventory plan) and ~/.claude/handoffs (cache-clock → handoff request) weren't mapped. Host now maps exact `.claude/mods` in exec args to `~/.nimbus/mods`, maps `mods-state` to `~/.nimbus/mods-state` and `handoffs` to `~/.nimbus/handoffs`, and `nativeFolders` recognizes root `plugin.json` as well as `.claude-plugin/plugin.json` (so path mapping and ~/.claude/mods listing include native mods).
- tool.call mods could not rewrite tool output: host.toolCall always returned the original executed text when exec ran (ignoring a mod's returned result), and results were only `{text}`. Input Router's Read/Bash/connector routing therefore never fired. Host now builds contract-shaped results (Read `{type:'text',file:{filePath,content,numLines,startLine,totalLines}}`, Bash `{stdout,stderr,interrupted}`, other tools text blocks) and extracts text from a mod-rewritten result (Read file.content, Bash stdout/stderr, string results, text blocks); callModTool uses the same extractor.
- Nimbus UI sent incomplete ui.render props: skins ToolUse hook threw `kindOf(undefined).startsWith` because `tool` was absent; CommandOutput lacked `command/args/isErrored` (skins table render threw on undefined command). Enriched ToolUse props in Chat ToolChip and Code ToolLine (tool_use_id, canonical tool, input, output, isRunning, isErrored, isInterrupted); extended MaskedText with modProps and passed CommandOutput command/args/isErrored in Transcript/ErrorCard. Screen-share and skins now render without hook failures.

**Verification**
- npm run typecheck pass. npm test pass: tests/run.mjs includes 6 new ModHost regression tests (path mapping incl mods-state/handoffs, structured Read/Bash results, rewritten-result extraction); tests/agentTeam.mjs all pass.
- Isolated all-17-mod harness (copied ~/.nimbus/mods to temp HOME, real ModHost + worker): 17/17 discover/start; no `.claude` created by exec; mods pane lists all 16 other mods; screen-share masks UserMessage/AssistantMessage/CommandOutput/ToolUse/ToolResult/ToolGroup + band; Input Router now routes Read (notes returned instead of 12k chars), Bash cat, and an MCP connector result; model-router judge changed subagent model; next-steps rendered suggested prompts above the prompt; helper-desk plan/step tool + nudge contexts; savvy-progress progress/step tools + pane; skins settings pane 114 nodes, markdown table tree, ToolUse rows render; no hook errors in logs.
- Live dev Electron CDP in isolated HOME/userData with all 17 mods enabled: Settings → Mods shows 17 cards, all "running" with expected hook counts and no errors; clean shutdown. (Real profile was left read-only except restoring the 11 missing manifest files and updating the Nimbus-owned switchboard mod's manifest lookup; config modsEnabled unchanged.)
- Built/installed via `npm run dist:app`: Developer-ID signed (not notarized; no notary credentials in env), copied to /Applications/Nimbus.app; app.asar sha256 4449c099ed1b88529f306468b95616f8e6dd6162c204a8ee70be7235c618cadf matches dist; codesign --verify --deep --strict passes. Installed-app CDP smoke in isolated HOME with all 17 mods enabled: Settings → Mods shows 17 cards, 17 running, 0 errors, no mod hook errors in main log.

## 54. Agent lifecycle, controls and restart recovery (2026-12-21)

- Worker IDs survive messages; execution IDs distinguish attempts. Keep the finish event after workspace cleanup and report delivery. Workflow journal reuse requires explicit resume, matching inputs and a reliable workspace revision. No detached children in isolated parents; workflow cancellation follows descendants.
- Agent and workflow agent() accept optional `model: "auto"`, `complexity` (simple/standard/complex), and `model_options` mapping tiers to provider model IDs. Omit model to inherit. TaskList recommends ready, unowned work; it does not schedule it.
- Example: `budget: {max_tokens: 24000}`. For `max_usd`, supply exact `model`, `input_usd_per_million` and `output_usd_per_million` inside budget. These caller-supplied rates are not a billing feed. Preflight estimates input; a response can overshoot. Limits are per agent across SendMessage, not aggregate limits on descendants or future runs.
- Code checkpoints include Plan mode and up to 24 unfinished worker summaries (descriptions and recent tool names). Continue starts a new run with transcript and a recheck instruction. No automatic replay, process restoration or exactly-once guarantee. The newest 24 report snapshots (6,000 characters each) can be fetched via TaskGet with report: IDs.

## 55. Tool calls, MCP and skill discovery (2026-12-21)

- Preserve valid calls when repairing malformed batches. Account for provider attempts and reject stale MCP catalog bindings. Server IDs, not display labels, identify connections. Unsolicited custom notifications require a live, explicit server and method subscription; payloads stay private to correlated requests.
- Skill metadata is revision-cached, source-qualified and filtered independently for slash commands and model use. Discovery ranks literal and related terms offline; no embedding service. Check all 16 catalogs (2,541 English keys).
- Run `npm test` (includes agentTeam, repair, recovery, controls, stress, MCP and registry tests). On macOS, `npm run build && npm run test:desktop` exercises an isolated Electron profile. Set NIMBUS_EXECUTABLE to a packaged Contents/MacOS/Nimbus binary to check that bundle.

## 56. Team execution and workspace safeguards (2026-12-21)

- Session preferences flow from NewSession / SessionView via Conversation.team and AgentRunRequest.team. The model cannot switch them on through Agent inputs. The graph uses task IDs and execution IDs, not display labels. The UI has 2,568 English keys and 16 catalogs.
- With scheduling enabled the root can call TaskRun({taskIds:[...]}) after defining dependencies. The scheduler reserves the selection, launches ready work, and releases successors only on success. It does not run every newly created task automatically.
- Verification uses the worker slot and budget, fresh context and an intersection of Read, Glob and Grep with the worker’s permissions. Scores are status indicators: 100 on first acceptance, 90 after correction, 0 on failure. A model verdict is not proof that tests ran. Retry is bounded to one correction and withheld after potentially mutating actions, cancellation, denied permission or exhausted budget.
- Shared observations are bounded and filtered. Persistent team-memory-v1.json holds only categorized outcome records, scoped to the canonical project or an explicitly global pool. It retains at most 256 entries and ignores records older than 30 days. Specialization uses smoothed completion rates among eligible built-ins. Long agent reports are summarized for parent handoff.
- Revision-aware workspaceGuard wraps authorized file calls. A clean parent is required for automatic merge. A successful apply leaves unstaged changes, the original Git index and the isolated checkout. Review the retained checkout manually after a conflict. No locking of unrelated programs or arbitrary shell writes.
- Aggregate limits cover a single run including descendants and verification. Configure a token limit or a USD limit with exact model and positive flat rates. Limits reserve estimated input and output, then settle provider usage. Separate sessions and unmetered auxiliary model calls are restricted while budgeting. Provider-side caching does not imply a billing discount.
- Incremental requests use a per-loop OpenAI Responses cursor with storage explicitly enabled. Only an exact transcript/prefix match allows continuation. Other endpoints remain stateless. Local stdio MCP sandboxing is configured separately from Team shell/code isolation. Use a preinstalled executable, not a network installer.
- Validation: npm test, npm run bench:agents, npm run build and npm run test:desktop. The desktop fixture holds a corrective retry until it sees the dependency graph, then checks that the dependent worker receives the accepted result.

## 57. Adaptive Team controls (2026-12-21)

- All new controls default off. Advanced agent settings live under Team. Scheduling exposes the draft-graph switch. 2,582 keys in each of 16 catalogs.
- teamRuntime.ts weights worker slots by complexity and free memory. Opted-in sessions share an endpoint limit (default 4, range 1–32) with throttle backoff. Provider slots are released before tools and joins. Worker watchdogs default to 300 seconds without progress and pause for user input. Task cycles and active worker wait cycles are separate checks.
- taskDecomposition.ts recognizes explicit English actions, numbered steps, phases and prerequisite references. It does not execute pasted text. The root must still choose TaskRun. Unrecognized requests follow the usual path.
- workerCheckpoint.ts limits snapshots to 24 hours and 256 KiB apiece. TaskList exposes compatible IDs for Agent.resume_checkpoint or TaskRun.resumeCheckpoints. Keep the original assignment and settings. Unsupported cases include forks, per-worker budgets, remote and isolated workspaces. In-flight mutating batches invalidate prior state. No recovery of partial tool output.
- workerReview.ts classifies failures before one optional correction. commandEvidence.ts records foreground Bash exits, not report text. Commands run under existing permissions. This is evidence of an exit code, not a guarantee of test coverage or proof against concurrent external changes.
- contextBudget.ts fits provider input without rewriting stored history. It may omit older turns and shorten large tool outputs; oversized protected content stops the request. modelRouting.ts uses up to 256 observations scoped by provider, endpoint, model and complexity. Verification scores are a proxy for accuracy; unpriced calls do not supply cost comparisons. Explicit model selection takes priority.

## 58. Gold Noir colour theme (2026-12-22)

- `appearance.colorTheme` (`default` | `gold-noir`), written to `<html data-palette>`; dark/light/system still applies. Styles live in `src/styles/gold-noir.css`. The palette overrides the chrome tints of the selected code theme, not its syntax colours.
- Ported from GrizzyBot's Noir Gold presets (palette and `gold-noir-background.webp` by the Reasonix Contributors). Picture is dark only; it dims while the viewed chat or Code session is running.


## 59. Permission hardening (2026-12-23)

- `code.bypassPermissions` only makes bypass *available*. A session bypasses only when its own `permissionMode` is `bypassPermissions` (pickers show it when the setting is on; it is never saved as the default or copied to a fork). Side sessions inherit it only from a bypassing parent.
- Auto mode runs known routine commands only (`electron/agent/commandRules.ts`). Everything else asks, or goes to the classifier. `userOnly` verdicts (credentials, Nimbus's own files, deletes outside the project) skip the classifier.
- `parseShellFull` analyses `$( )`, backticks, subshells, keywords, heredocs, comments and attached redirects. It is a guard, not a sandbox: project scripts still run arbitrary code.
- Writes to userData and `~/.nimbus` always ask, except the work folders in `APP_WORK_DIRS`. Subagent `cwd` must be inside the project or a trusted folder.
- Tests: `tests/permissions.cjs`.


## 60. Settings and plugins from chat (2026-12-23)

- `NimbusSettings` (`electron/agent/selfConfig.ts`) reads and changes settings live through `updateConfig`. Paths and values are checked against `DEFAULT_CONFIG`; secrets are hidden. Everyday settings follow the session's mode; anything that widens access needs the user. Direct edits of `nimbus-config.json` are refused: the app holds settings in memory and would overwrite them.
- `NimbusPlugins` and `/plugin …` (`electron/agent/pluginInstall.ts`) install from Claude-format marketplaces into `<userData>/plugins/installed`, using git over https. The official marketplace is built in; others are stored in `plugin-marketplaces.json`. Plugin slash commands (`commands/*.md`) only work after migration (section 61).
- Plugin hooks get `CLAUDE_PLUGIN_ROOT`; `additionalContext` from SessionStart hooks reaches the system prompt; a SessionStart matcher is tested against `startup`. Plugin skills also answer to `plugin:skill`.
- PreToolUse hooks block with `hookSpecificOutput.permissionDecision: "deny"`, `decision: "deny"|"block"` or exit code 2 (stderr is the reason). `permissionDecision: "ask"` always asks the user, also in bypass mode; agents that may not ask are denied. `"allow"` never widens access.
- A plugin's `.mcp.json` may list servers with or without the `mcpServers` wrapper.
- Plugin hooks Nimbus skips (other events, non-command types, exec-form `args`, hooks declared in `plugin.json`) or only partly supports (`if` is ignored, so the hook runs on every matching call) are listed after install, in `/plugin list` and in Settings (`readPluginHooks`).
- The running `Nimbus.app` cannot be edited in any mode (`appBundle`). A source checkout is an ordinary project.
- Tests: `tests/selfConfig.cjs`; `NIMBUS_LIVE_PLUGIN=superpowers npm run test:desktop` installs a real plugin in a temporary profile.


## 61. Checking and migrating plugins (2026-12-23)

- `planMigration` (`electron/agent/pluginMigrate.ts`) reads a Claude plugin or an OpenCode setup (v1 or v2: a project with `.opencode`, `opencode.json(c)`, `~/.config/opencode`) and returns the report and the converted files together, so the check always matches what migrating does. It runs no plugin code. `writePlan` builds the copy; the original is only read.
- Reached by `/plugin check|migrate <name or folder>` (opens the window in Settings > Plugins), a plugin's menu, or the agent's `NimbusPlugins` tool (`migrate` asks the user). The copy lands in `<userData>/plugins/installed/<slug>`, **turned off**. `/plugin update` migrates again from the recorded source and keeps the switch and the plugin's `.data`. A plugin of the same name from another source is never replaced. Other plugins keep their switches; turning the copy on in the window turns a listed original off, so hooks don't run twice.
- Slash commands become skills with a short preface on `$ARGUMENTS`, `$1`, `` !`cmd` `` and `@file`. Names the composers reserve get the plugin's name in front (keep `RESERVED` in step with the built-in slash commands). OpenCode commands are user-only (`disable-model-invocation`).
- Finer tool limits (`Bash(git *)`, OpenCode patterns) are not enforced: Claude agents keep the tool, OpenCode agents keep the general rule; the report says so. OpenCode models and global permissions are dropped.
- OpenCode plugins and custom tools are programs for its own API. They are listed, never copied or run.
- MCP keys written in an OpenCode config are copied into the plugin's `.mcp.json` (mode 0600); reports name the server, never the value.
- Agent files also accept `disallowedTools` and `maxTurns`. Plugin hooks get `CLAUDE_PROJECT_DIR`; plain text from a plugin's SessionStart hook becomes context.
- `miniYaml.ts` covers the YAML and JSONC used by these files, not all of YAML.
- Tests: `tests/pluginMigrate.cjs`; `npm run test:desktop` goes through the window.
