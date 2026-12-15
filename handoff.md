# Nimbus — Project Handoff

Rebranded Electron clone of Claude.app named **Nimbus** (bundle ID `app.nimbus.chat`), built for latest macOS (Xcode 27 / macOS 26, arm64) with a Liquid Glass icon and local-model provider support.

Project root: `/Volumes/WorkSpaces/ZZZZ/Nimbus`

---

## 1. What it is

- Local-first chat desktop app. Talks to local or cloud models through OpenAI-compatible and Anthropic endpoints.
- **Providers:** LM Studio, Ollama, Custom (OpenAI-compatible), Anthropic. (Gemini was explicitly declined.)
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
cd /Volumes/WorkSpaces/ZZZZ/Nimbus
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

Rebuilt to match the reference desktop app structure from REA analysis of /Applications/Claude.app (ASAR inventory+extraction, i18n catalog, live menu dump, window captures, engine string analysis). Specs: docs/PARITY-SPEC.md, docs/AGENTS-SPEC.md, captures+schemas in docs/reference/ (delete before sharing - captures include personal names).

Architecture: one main window (hidden-inset titlebar, Chat|Code switch); Chat mode (greeting composer, project/model/permission pickers, attachments, streaming transcript, artifact Preview); Code mode (folder sessions, env picker+worktree, agent transcript with tool lines/agent cards/permission+question+plan cards/todos, slash commands incl /btw /fork /ultrareview, right panel Details/Changes/Browser/Files/Terminal with xterm+node-pty); in-window Settings modal (12 pages + shortcuts recorder, Plugins with MCP/Skills/Agents); Search modal; Quick Entry + global shortcut; tray; nimbus:// deep links; keep-awake, quiet hours, break reminders, login item, main-owned zoom, Dock bounce; full menu bar from shared/shortcuts.ts (Split View omitted).

Agent engine (electron/agent, electron-free core): streaming tool loop OpenAI+Anthropic, 38 tools with reference names/params incl. LSP, Workflow (child-process agent/parallel/phase/log), SetGoal/GetGoal/PauseGoal stop-check evaluator, browser_open/text/screenshot, screen_capture, Monitor, Cron, memory tools, MCP tools/resources/prompts (prompts surface as skills). Subagents: general-purpose/Explore/Plan (read-only enforced)/fork + markdown agents (~/.nimbus/agents, <cwd>/.nimbus/agents), parallel cap 4, background hand-back, teams+SendMessage resume/relay, worktree isolation. Plan mode approval-gated. Hooks (SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/SubagentStart/Stop/SubagentStop, JSON stdin/stdout, exit-2 deny, updatedInput) via config.code.hooks. Project memory AGENTS.md/CLAUDE.md hierarchy cwd->git-root->user (code.projectMemory). Auto-mode model classifier (code.autoClassifier, hard denylist absolute). Auto-compaction at 80%.

Contract: shared/types.ts AppConfig sections + shared/defaults.ts deep merge + shared/shortcuts.ts + src/types/preload.d.ts (55 methods). Additive goal/hook event-Shape changes listed in Lane D report.

Verification (final build): tsc web+node exit 0; build+dist:app clean; packaged CDP E2E vs mock OpenAI server 7/7 (render, bridge, chat stream+persist, agent Read round-trip, tool line, Settings); Lane D mock proof 57/57 (hooks, LSP stub+real sourcekit, Workflow parallel, teammate resume, goal NOT_MET->MET, classifier ALLOW/DENY, MCP prompt skill, browser_text, screen_capture image). Harnesses in /private/var/folders/.../T/opencode (nimbus-final-e2e.mjs, proof/proof.cjs). Reference app refuses debug switches, so its captures were window screenshots + AppleScript menu dumps.

Remaining limitations: model quality depends on configured provider; no synthetic computer-use clicks/typing (observation only); remote isolation + Workflow resumeFromRunId error clearly; nested-dir memory loads at run start only; hooks/projectMemory/autoClassifier have config but no Settings UI yet (edit nimbus-config.json); Desktop Open System Settings needs x-apple scheme allowlisted in main; app unsigned; hardware-acceleration needs relaunch.
