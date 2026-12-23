<div align="center">

<img src="src/assets/nimbus-icon.png" alt="Nimbus icon" width="128" height="128">

# ☁️ Nimbus

**A local-first AI workspace for macOS — chat, code, agents, and mods, powered by the models you already run.**

[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-black?logo=apple&logoColor=white)](https://www.apple.com/macos/)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Version](https://img.shields.io/badge/version-0.16.0-blue)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

> **Your keys, your models, your machine.** Nimbus connects to the providers you already use — the built-in Local MLX runtime, local servers like LM Studio and Ollama, or cloud APIs with your own keys — and keeps your conversations, config, and files on your Mac. No account, no subscription, no lock-in.

---

## 📑 Contents

- [✨ What is Nimbus?](#-what-is-nimbus)
- [📸 Screenshots](#-screenshots)
- [🚀 Features](#-features)
- [🔌 Providers](#-providers)
- [🧩 Mods](#-mods)
- [📦 Install](#-install)
- [🛠️ Development](#️-development)
- [❓ FAQ](#-faq)
- [📄 License](#-license)

---

## ✨ What is Nimbus?

Nimbus is a native macOS desktop app for working with AI — chatting, writing and debugging code, browsing the web, running scheduled tasks, and building little interface helpers called **mods**. It is built around a real agent engine: the same tools, permissions, subagents, and MCP support work in Chat *and* in Code, so a conversation can go from a question to reading your files, running a build, and fixing what's broken without leaving the app.

Point it at a local model server and it runs fully offline. Point it at Anthropic, OpenRouter, or any OpenAI-compatible endpoint with your own API key and it runs in the cloud. Either way, prompt caching is handled for you where the provider supports it, so long chats don't re-send (and re-pay for) their whole history on every turn.

---

## 📸 Screenshots

| Chat | Settings → Mods |
| :---: | :---: |
| ![Nimbus chat home](docs/screenshots/chat.png) | ![Nimbus Mods settings](docs/screenshots/mods-settings.png) |

---

## 🚀 Features

### 💬 Chat

- Agent-backed conversations with streaming replies, thinking, attachments, and tool use — Chat can read/write files, fetch pages, and call MCP tools when the task needs it. Attachments and `Read` support PDF, DOCX, PPTX, XLSX and EPUB; per-chat Incognito keeps a chat out of disk, search, Spotlight and memory.
- **Artifacts window:** documents, pages, charts, slides, designs and other standalone pieces open in a side window next to the chat — Preview/Code tabs, Artifact Studio visual slides/design editors, comments, version history, copy, download, PDF/PPTX export, full-screen present — and are saved into your artifact library on disk. Updating an artifact re-emits it as a new version under the same name. Agents (including scheduled routines) can also manage **live artifact folders** directly with `CreateArtifact`/`UpdateArtifact`/`ListArtifacts`/`ReadArtifact` — read one back and patch it in place on the next run. The folder location is yours to choose under Settings → Capabilities → Artifact folder. From any artifact you can also jump straight into the built-in browser (Open in Browser), and agents can `browser_open` artifact pages by their `file://` path. Opening an artifact's (even emptied) chat shows the artifact itself right in the panel. Pages get `window.ArtifactStore` plus `window.NimbusArtifact` notify/openExternal capabilities; install an artifact as a standalone Swift/WKWebView app with optional tray, notifications and floating window from the artifact menu.
- **Voice:** microphone dictation in the Chat and Code composers plus a global dictation HUD (**⌃⇧Space**, paste into any app), transcribed locally by Whisper on this Mac, plus read-aloud replies with a macOS voice. Configure under Settings → Capabilities → Voice. Hidden secrets (provider keys, Google OAuth tokens, MCP env/headers) are encrypted at rest with macOS Keychain via Electron safeStorage.
- Projects to group related chats, a library of saved conversations and artifacts, full-text chat search (SQLite FTS5 index merged with the ⌘K palette), and a Quick Entry window that can attach the file open in the front app or a screenshot.
- A model picker grouped by provider — expand or collapse each provider's section, search across models, and pick an effort level (Low / Medium / High), remembered per provider.
- **Built-in Local MLX provider (Apple Silicon):** Nimbus owns a private `mlx-lm` Python runtime in its app data, installs/updates the latest `mlx-lm` on first use, and runs `mlx_lm.server` for the selected model. In Settings → Providers → Local MLX you can search Hugging Face (`mlx-community`) and download models with a progress bar, choose the model storage folder, add extra folders to scan, and rescan. It also scans Nimbus's own MLXModels folder, GrizzyCode/GrizzyBot MLXModels folders, the Hugging Face cache and LM Studio folders. Models work in Chat and Code with tool calling, reasoning and streaming through the OpenAI-compatible server.

### 🧑‍💻 Code mode

- Sessions scoped to a folder, with git status/diffs, worktrees, an integrated terminal, and file previews.
- Plan mode, permission modes (manual, auto, accept-edits, don't-ask, bypass), an auto-approval safety classifier, hooks (PreToolUse/PostToolUse/SessionStart/…), and a Bash sandbox (Seatbelt: off / sandbox / strict). Choosing **Always allow** on a permission prompt saves the rule for future sessions — manage and delete saved rules under **Settings → Always Allow**; they persist across restarts.
- Multiple transcript views (normal, focus, thinking, verbose), file-restoring rewind, fork, side questions (`/btw`), context compaction, review comments on diffs, a subagent strip, durable prompt queue, trace export (`NIMBUS_TRACE=1`), custom output styles from `~/.nimbus/output-styles/*.md`, and optional experimental Code Mode (`RunCode`: JavaScript calling `tools.call()`, off by default). Open a session in a new window or a split-view pane from its menu.

### 🤖 Agents & subagents

- Built-in agents — `general-purpose`, `Explore`, `Plan`, `fork` — plus your own markdown agents from `~/.nimbus/agents`, project folders, and plugins.
- Parallel subagents (background runs report back when done), agent teams with direct messaging, and dynamic workflows with journaled resume.
- Worker cards show queued, running and finalizing stages, usage and incomplete results. After a restart, **Continue** asks the model to check the current state before resuming an interrupted Code request. **Dismiss** keeps the transcript. Neither restores a running process.
- Agents inherit their model by default. Optional `model: "auto"` selects by task complexity within the same provider. Agent and workflow calls can set token and USD budgets; a response can exceed the limit before usage arrives. TaskList suggests unassigned work whose dependencies are complete.
- Open **Team** in a new or existing Code session to enable dependency scheduling, independent review, safe retries, adaptive effort, specialist selection or aggregate budgets. Follow task dependencies and worker progress in the graph, stop a worker or message an eligible teammate. Settings apply to the next run.
- **TaskRun** accepts up to 16 unassigned tasks. Workers share relevant report excerpts within the run. Optional project or global memory retains task categories, file types, built-in roles and outcomes for up to 30 days, not transcripts. The verifier gets a fresh context with read-only tools. A rejected result blocks dependent work.
- With scheduling enabled, **Split complex requests** drafts dependencies from explicit multi-step instructions. Review the graph before delegation. Cycles block affected jobs, not independent tasks.
- **Advanced agent settings** can limit provider concurrency, detect stalled workers, fit context to a token cap, and select models from measured outcomes. Retry distinguishes permission, infrastructure, assumption and model failures. It never automatically repeats a Bash action.
- **Require passing verification commands** accepts 1–8 exact commands, one per line (for example, `npm run typecheck`). Each worker must run them in the foreground in its assignment directory under normal permissions. A missing tool, denial or failed check blocks acceptance. Use only commands you trust; each worker may run them separately.
- **Resume agents from checkpoints** saves eligible local workers after successful tool batches. Ask for a matching checkpoint from TaskList to resume. Checkpoints expire after 24 hours and use OS-backed encryption when available, otherwise only process memory. A changed workspace or mismatched permissions prevent restoration.
- Parallel file tools check for stale reads and conflicting writes. Auto-merge applies successful worktree changes as **unstaged** edits to a clean parent and retains the child checkout. Conflicts require manual review. Shell commands and external editors do not participate in Nimbus’s file locks.
- Repeated reads and searches reuse unchanged results. **Reuse context** opts into response storage at the official OpenAI Responses endpoint. Other providers continue using full requests with provider-specific caching where supported.
- Custom agents can restrict tools, run read-only, or isolate in a worktree or over SSH.

### 🛠️ Tools & MCP

- 50+ built-in tools: files (incl. PDF/DOCX/PPTX/XLSX/EPUB reading), shell, search, web, browser, real Chrome bridge (`chrome_tabs`/`active_tab`/`navigate`/`eval`/`screenshot` — load the generated extension once from Settings → Capabilities), computer control (Accessibility tree `computer_ax`, per-app always-allow list, Vision-OCR watch-record → skill), Android emulator (`android_*` via SDK emulator/adb), iOS Simulator, LSP, tasks, memory, goals, workflows, and optional experimental Code Mode (`RunCode`).
- ToolSearch and ListSkills match names and related terms locally, within each agent’s available inventory. Manual-only skills can be invoked by slash command without exposing them for model invocation.
- On macOS, opt into a sandbox for an individual local stdio server in **Settings → Plugins**. Team sandboxing separately restricts shell and code execution. These switches do not sandbox remote services or arbitrary external software.
- Full MCP client: stdio, Streamable HTTP, and legacy SSE servers; per-tool policies (allow / ask / deny); resources, prompts, elicitation, and sampling.
- Built-in Google connectors — Gmail, Google Calendar, Sheets, Docs, and Drive — as internal MCP servers, using **your own** Google OAuth client (Desktop app type) from Settings → Plugins. One sign-in (fixed redirect `http://127.0.0.1:8765`) unlocks all five, so a client already registered with that redirect URI (e.g. for GrizzyBot) works here unchanged; tokens stay on disk with owner-only permissions. Gmail search/read/send/drafts (cc/bcc/html), Calendar reads by natural time window (“today”, “this week”, a date range) or text search, timed/all-day/recurring events (including day-of-month repeats like `{day: 5, repeat: monthly}`), Sheets read/append by id, URL or range, Docs create/find/read, and Drive search/upload/read.

### 🧩 Plugins, Skills & Agents

- A Plugins page for MCP servers, connectors, skills, and agents, with colored sections, per-server tool policies, and bulk controls.
- Claude-layout compatible: Nimbus discovers plugins, skills, and agents in `~/.claude` (and GrizzyCode's folders) read-only, alongside its own `~/.nimbus` folders. Claude desktop/Code config can be imported into Nimbus from Settings.
- Create, import, and delete skills from the UI; agents and skills can also be authored as files. Original built-in skills are seeded for Word documents, PDFs, presentations, spreadsheets and design systems.
- **Design systems library:** add a folder of tokens/fonts/components under Settings → Desktop app, update/remove it, and set one as default; Nimbus copies it privately (up to 1,024 files / 256 MB) and injects it into new slides, designs and artifacts.
- **Backup & migration:** export/import a portable local backup (sessions only, merge, or import as my own; credentials are never exported), import Claude Code CLI JSONL sessions from `~/.claude/projects`, and clean Chromium caches/logs/old tool outputs under Settings → Desktop app.

### 🎛️ Mods

Mods are small sandboxed programs — panels, status bars, slash commands, and prompt helpers that hook around your chats, in the Claude Code mod format. **Migrate to Nimbus…** rewrites any Claude Code mod into native Nimbus form (root `plugin.json`, `'nimbus'` imports, `~/.nimbus` paths) so it runs standalone with no Claude Code files present. See [🧩 Mods](#-mods) below and [`docs/MODS.md`](docs/MODS.md).

### 🎨 Appearance & themes

- Light and dark interface themes plus a deep bench of code themes — including the coffee set: **Shades of Coffee**, **Morning Brew — Dark Roast**, and **Pumpkin Hearth**. Picking a code theme tints the whole app chrome.
- A “New look (Beta)” density toggle, resizable sidebars (drag, double-click to reset), interface/response fonts, text sizes, zoom, motion and contrast controls.

### ⏰ Routines, notifications & more

- **Routines:** scheduled tasks (daily, weekly, on folder changes, webhook, …) that run headlessly and report back as chats, with a template gallery. Agents know your routines by name via `ListRoutines`/`RunRoutine`, so “build an artifact from my Morning Brief routine” just works.
- Notifications with quiet hours, break reminders, keep-awake, login item, menu-bar tray with chat/token summary and usage actions, Spotlight indexing + Handoff donation, Finder Quick Action, and `nimbus://` deep links (chat/session, artifact, search, settings).
- **Design tab & artifacts:** slides, documents, sheets, data views, and little interactive tools, with reusable templates.
- **iOS Simulator pane:** list/boot/erase devices, install and launch apps, and screenshot — from the UI or through agent tools. Android emulator tools cover AVD list/start/stop, APK install, app launch, URL open and screenshots.
- **Security & storage:** provider keys, Google OAuth tokens and MCP secrets are encrypted at rest with macOS Keychain via Electron safeStorage; hardened-runtime entitlements and Info.plist usage strings are configured; signed builds use Developer ID (notarization requires `NOTARY_PROFILE` or App Store Connect credentials).

---

## 🛡️ Hardening & depth (2026-12-19)

- Renderer windows run sandboxed with a strict production CSP; Markdown HTML is sanitized; permissions are denied by default.
- Real Chrome control is opt-in and asks per site; desktop extensions (.dxt/.mcpb) show a consent + configuration sheet and are never silently installed.
- RunCode and browser_repl run in a restricted guest process (no network, no filesystem writes or home/cache reads); Bash sandbox protects credential stores.
- `browser_repl` gives the agent a persistent Playwright-style browser API and can surface its tab in the visible Browser pane; interactive artifacts get a persistent DB/history, permissioned `data/` files, messages to Claude, downloads, and Studio editors gained layouts, layers, undo/redo and alignment.
- Document skills now include bundled scripts/validators for Word, PowerPoint, Excel, PDF and design systems; PDF reading falls back to on-device Vision OCR; dictation falls back to macOS on-device Speech; three Finder services and real Option double-tap are installed.
- Builds ship compiled Swift helpers under Resources/helpers, and `verify:release` checks Developer ID, notarization staple and Gatekeeper acceptance (notarization credentials required).
- Code mode has a real multipane workspace (split up/down/left/right, drag-resize, move/focus/close panes, per-window persisted layouts, sidebar collapse, keyboard shortcuts) plus agent tools `open_session_in`, `close_split`, `set_sidebar_collapsed`, `get_window_layout`, `focus_pane` and `move_pane` with safety refusals.
- iOS Simulator control gained CGEvent tap/swipe/long-press/pinch/type/key gestures, Vision OCR UI inspection, app containers/push/appearance/status bar, and xcodebuild build-run; Android gained adb gestures/text/keyevents, UIAutomator hierarchy inspection, app list/focus, Gradle build-run, and guarded AVD create/delete with per-action consent.
- GitHub and Office 365 MCP connectors ship as dependency-free bundled servers (`nimbus:github`, `nimbus:office365`) with token/device-code auth; presets are ready to configure and enable.
- The UI is localized in 16 languages (English, German, Spanish, French, Italian, Portuguese, Japanese, Korean, Russian, Chinese, Arabic, Hebrew, Dutch, Polish, Turkish, Ukrainian) with 2,582 extracted UI keys, RTL layout for Arabic/Hebrew, and live locale switching.
- Conversations are stored per-session with an index and one-time legacy migration; file search, chat FTS indexing, Office/EPUB extraction, and git status/diff run in worker threads; heavy PDF/OCR work stays in helper processes.
- Watch-record teach flow captures a screen/OCR/pointer/keyboard/voice timeline with a native event-tap helper, review/trim UI, thumbnails, narration notes and skill generation; the helper redacts input during secure input.
- Artifacts load bundled offline Chart.js, Grid.js, Mermaid and Inter/JetBrains Mono/Source Serif 4 fonts from a local `nimbus-artifact://` scheme; standalone HTML export inlines only the libraries/fonts used. Workers, connectors, artifact libs and helpers are all shipped under Resources.

- Electron fuses are hardened in release builds (RunAsNode/NodeOptions/CLI inspect disabled; cookie encryption, ASAR integrity, OnlyLoadAppFromAsar enabled; no source maps shipped); the packaged renderer runs from the privileged nimbus-ui:// scheme and verify:release asserts fuses, maps, signature, notarization and Gatekeeper. Node-based tools/connectors run through Electron utilityProcess; RunCode/browser_repl use sandboxed system JSC; the Chrome native host is a compiled Swift helper.
- Artifact runtime Phase 2: Firestore-like realtime DB (where/orderBy/limit/pagination/search/onSnapshot/doc refs/transactions/diff/restore/quota), in-artifact streaming sample() AI calls, blob asset store served via nimbus-artifact://, read-only project files, and per-artifact permission prompts for camera/microphone/geolocation/MIDI/speech/screenshare/motion/notifications.
- Computer use depth: app-targeted AX actions, screen list/capture/zoom, clipboard, mouse lifecycle/hold keys, sequential batches, and 1Password/password-field guards; device setup adds optional idb simulator bridge, simulator lifecycle UI, and verified Android SDK bootstrap (manifest checksum, license acceptance, adb hash verification).
- Connectors expanded to 75 GitHub tools (toolsets, read-only, lockdown, PAT/gh/OAuth) and 53 Office 365 tools (mail/calendar/contacts/Teams/SharePoint/OneDrive/Excel/Word/PowerPoint/OneNote/Planner).
- Watch recording now shows a floating always-on-top HUD with elapsed time, frame/event counts, warnings, mic toggle, Done/Discard/Review actions. All UI copy is extracted (0 hardcoded strings; 2,534 keys across 16 locales); Studio slides/design have file-backed appifact project formats (deck.json/deck.css/slides HTML; canvas.json/boards) with import/export.
- Linked side sessions: the agent can start or hand off real Code sessions (`start_session` / `hand_off_to_session`) with fresh or forked context, git worktree isolation and nesting under the parent session in the sidebar; each runs headlessly in the background, reports back as a `<side-sessions-event>` note that auto-continues the parent when idle, and can be coordinated with `list_sessions`, `read_transcript`, `send_message`, `get_session` and `stop_session`. Hooks now support action types (command, agent, prompt, http, mcp_tool) with template placeholders and a Settings → Code action picker.
- Multi-agent orchestration: dynamic workflows are on by default (matching Claude Desktop's default), several Agent calls in one turn run concurrently up to the 4-agent cap, and scripts in the Workflow tool now execute `parallel()` agents truly concurrently. Workflows have live phase cards with nested agent cards, background mode with task ids (`TaskGet`/`TaskStop`), stop controls, approval prompts and journal resume. Agents are linked to their exact tool calls (including nested fork children and workflow agents), teammates share a task board with owners/blockers, `SendMessage` delivers to main/siblings and resumes finished agents, and background agents/workflows wake the main agent with their results.

## 🔌 Providers

Bring your own key (or none, for local servers). Switch providers and models per chat or session. Any provider can be **turned off** (not deleted) with the switch on its card in Settings → Providers — it's then hidden from model pickers and new runs refuse it until you turn it back on.

| Provider | Type | Notes |
| :--- | :--- | :--- |
| **Local MLX** | Local (built-in) | Apple Silicon; managed `mlx-lm` runtime + `mlx_lm.server`, Hugging Face (`mlx-community`) search/download, storage & scan folders |
| **LM Studio** | Local | `http://localhost:1234/v1` by default |
| **Ollama** | Local | Any Ollama OpenAI-compatible endpoint |
| **oMLX** | Local | `http://127.0.0.1:8000/v1` by default |
| **OpenCode** | Cloud/local gateway | OpenCode Zen endpoint |
| **OpenRouter** | Cloud | 300k+ models, `prompt_cache_key` supported |
| **Anthropic** | Cloud | Native API with prompt-cache breakpoints |
| **Custom** | OpenAI-compatible | Any endpoint speaking the OpenAI chat API |

> ⚡ **Prompt caching:** Nimbus splits the system prompt into a stable static prefix and a dynamic suffix, marks cache breakpoints for Anthropic, and sends `prompt_cache_key` to OpenAI/OpenRouter — so repeat turns read from cache instead of re-sending everything. The Details pane shows the split (`X cached · Y new`). Oversized tool output spills to files you can read back instead of being truncated away.

---

## 🧩 Mods

Mods add panels, status bars, commands and helpers around your chats, in the same format as Claude Code mods — so mods installed there appear in Nimbus too, and can be **ported** into Nimbus's own `~/.nimbus/mods/` folder to edit and delete here — or **migrated** (**Migrate to Nimbus…** on the mod card), which also rewrites the copy into native Nimbus form (`plugin.json` manifest, `'nimbus'` engine import, `~/.nimbus` paths) so it no longer depends on Claude Code files at all. Type `/mods` in any chat or code session to open the switchboard.

```tsx
// ~/.nimbus/mods/hello/hooks/register.tsx
export const register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'hello', description: 'Say hello from your mod' })
    return next(e)
  })
  on('command.run', { command: 'hello' }, async () => ({ text: 'Hello from your mod 👋' }))
}
```

Mods run sandboxed (one worker each; no Node, no `require`), hook events like `prompt.submit`, `tool.call`, and `ui.render`, and get a `$` API for UI, session, model, files, processes, and per-mod storage. Mods can also spawn subagents (`$.agent.spawn`), register their own agent types (`$.agent.register`), and hide agent types from the model (`agent.offer`). **Mods are programs** — only turn on ones you trust. Full details: [`docs/MODS.md`](docs/MODS.md).

---

## 📦 Install

**From source** (macOS, Apple Silicon):

```bash
git clone <this-repo> Nimbus
cd Nimbus
npm install
npm run dist:app        # builds the app into dist/mac-arm64/
cp -R dist/mac-arm64/Nimbus.app /Applications/
```

Then launch **Nimbus** from `/Applications`, open **Settings → Providers**, and add your server or API key:

- **Local:** start LM Studio / Ollama / oMLX, load a model, done — no key needed.
- **Cloud:** paste your key for Anthropic, OpenRouter, OpenCode, or your own OpenAI-compatible endpoint.

> 💡 Coming from Claude? Nimbus can import your Claude desktop and Claude Code configuration (MCP servers and hooks) from Settings — your existing setup carries over.

---

## 🛠️ Development

**Prerequisites:** Node.js LTS and npm. macOS with Xcode Command Line Tools (for `zip`/`unzip` used by mod export/install).

| Command | What it does |
| :--- | :--- |
| `npm run dev` | Launch the app in development mode with hot reload |
| `npm run typecheck` | Type-check renderer + main process (both must pass) |
| `npm run build` | Production bundle into `out/` |
| `npm run dist:app` | Build + package `Nimbus.app` (macOS arm64, unpackaged dir) |

**Project layout**

```
electron/   Main process: agent engine, providers, MCP, mods host, services, IPC
shared/     Types and defaults shared between main and renderer
src/        React renderer (Chat, Code, Settings, Mods, Design, Library)
docs/       MODS.md and other documentation
```

The agent engine (prompts, tool loop, permissions, subagents, workflows) lives in `electron/agent/`; the mod host (discovery, sandbox workers, `$` API, lifecycle) lives in `electron/mods/` with glue in `electron/services/modsGlue.ts`.

---

## ❓ FAQ

**Where does my data live?**
Config in `nimbus-config.json` and conversations alongside it in the app's user-data folder (or your chosen storage folder). Sessions persist across restarts unless you turn off **Save chat history on this Mac** in Settings → Privacy — then they live only in memory and are erased at quit. Your Nimbus home is `~/.nimbus/` (mods, skills, agents, mod data). Local-model chats never leave the machine; cloud chats go only to the provider **you** configured.

**Which models can I use?**
Anything your provider serves: local models from LM Studio/Ollama/oMLX, Anthropic models, OpenRouter's catalog, OpenCode Zen, or any OpenAI-compatible endpoint. Use **Load models** in the picker to fetch a provider's list.

**Can I bring my Claude Code plugins, skills, and mods?**
Yes. Nimbus discovers Claude-layout plugins/skills/agents in `~/.claude` and Claude Code mods in `~/.claude/mods` (plus GrizzyCode's folders) read-only. Use **Port to Nimbus…** on a mod card to copy it into `~/.nimbus/mods/` where you can edit it, or **Migrate to Nimbus…** to also rewrite that copy into native Nimbus form — it then runs standalone and never touches `~/.claude` again. Nothing is ever written back into `~/.claude` by Nimbus mods.

**Is Nimbus affiliated with Anthropic?**
No. Nimbus is an independent, local-first client that works with many providers; “Claude” names above refer to the provider and to the open plugin/mod formats it can read.

---

## 📄 License

Released under the **MIT License** — see [`LICENSE`](LICENSE). Third-party material is listed in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

<div align="center">

---

☁️ **Nimbus** — your models, your machine, your mods.

</div>