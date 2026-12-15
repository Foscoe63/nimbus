# Nimbus parity spec (derived from REA analysis of the reference desktop app)

Goal: Nimbus is a **rebranded, local-first** desktop app that matches the *structure, layout and behaviour* of the reference
app's two modes (Chat and Code), its in-window Settings, its menu bar and its desktop integrations.
Backends are LM Studio / Ollama / Custom OpenAI-compatible / Anthropic. Everything must be **wired and functional** —
no dead buttons. If a reference feature cannot be real in a local app, leave it out (do not ship a decoration).

## Hard constraints
- Name is **Nimbus** (bundle `app.nimbus.chat`). Never write "Claude" or "Anthropic" in UI copy except the provider name "Anthropic" in the provider list.
- Do NOT copy proprietary assets: no Anthropic fonts, no Anthropic icon font, no logos. Use the system font stack and `lucide-react` icons.
- Write your own descriptive copy (short). Labels may mirror the reference where they are plain functional words.
- Stack: Electron 45, electron-vite, React 19, TypeScript. CJS main/preload. Preload has `sandbox:false`. No new native modules.
- Types/config/IPC contract is FROZEN: `shared/types.ts`, `shared/defaults.ts`, `shared/shortcuts.ts`, `src/types/preload.d.ts`, `src/lib/api.ts`.
  If you believe the contract needs a change, make the smallest additive change and list it in your final report.
- Use `import { api } from '../lib/api'` for every IPC call. Use `lucide-react` for icons.
- Typecheck what you own: `npx tsc --noEmit -p tsconfig.json` (renderer) / `-p tsconfig.node.json` (main). Do not run `npm run dist`.
- Reference screenshots (1514x864-ish captures of the real app) are in `docs/reference/` — look at them.

## Design tokens (sampled from the reference, dark theme)
sidebar `#1E1D1B` · main `#202020` · right pane `#21232D` · modal/card `#272727` · composer/input `#383838`
selected row `#3C3B3B` · button `#505050`/`#363636` · divider ≈ `rgba(255,255,255,.08)` · accent (toggles, links, primary) `#007ECF`
text `#ECECEC`, muted `#9A9A9A`. Radius: rows 8px, cards/modals 14px, composer 18px. Row height 34px. Sidebar 318px (collapsible),
side panel ~327px (collapsible). Font: system UI stack, 14px body, headings 600. Light theme = invert sensibly (warm off-white `#F7F5F2`, sidebar `#EFEBE5`).

## Reference app: findings (REA: ASAR inventory, i18n catalog, live window + menu-bar dump)
Windows: main window, Quick Entry (small frameless prompt, global shortcut "tap Option twice"), About, Find-in-page bar, file viewer.
Desktop integration: tray/menu-bar item, global shortcut, Dock bounce, keep-awake (powerSaveBlocker), login item, deep links
(`claude://…/new`, `…/code/new`, `…/code/continue?session=last`, `…/code/needs-input`) → Nimbus uses `nimbus://chat/new`, `nimbus://code/new`,
`nimbus://code/continue`, `nimbus://code/needs-input`.

### Main window layout
- Title area (traffic lights at left): sidebar-toggle, back/forward chevrons, and a **Chat | Code segmented mode switch**. Right side of title bar: context actions.
- **Sidebar**: `New chat` (Code: `New session`) row, `Create ›` (menu), `Pinned` section, then Chat: `Recents` list + `Show all`;
  Code: `Folders` (each folder = environment; sessions nested under it with a status/branch glyph; `Recents` row).
  Bottom: `Your library`, `Explore`, `Search`, and the **account row** (`Name · Local`) → account menu
  (Settings ⌘, · Usage % · Language · Help ›  | Get API keys ↗ (opens Settings > Providers)).
- **Chat home**: centered greeting by time of day ("Good morning/afternoon/evening, {name}") with a logo glyph; large composer
  (`How can I help you today?`) with `+` (menu: Upload or add files ⌘U, Add folder, Memory ✓ toggle), dictation mic placeholder omitted;
  under it: `Project or folder ▾` picker (search projects, New project, Add folder), model picker (`{model} {effort}` with Effort submenu Low/Medium/High),
  permission-mode picker (`Manual` — asks before tools; `Auto` — runs on its own). Bottom center: `Recents ↓`.
  Chat view: transcript (user bubbles right, assistant plain text), per-message hover actions (copy, retry), code blocks with copy + (Artifacts) Preview.
- **Code home (New session)**: centered **environment picker** (search environments; list of folders; `Choose environment ▾` → folder dialog),
  composer `Describe a task or ask a question`, bottom row: environment chip, `Worktree` checkbox, model+effort, permission mode.
  Right side panel when empty: launcher list — Changes ⇧⌘D, Browser ⇧⌘B, Files ⇧⌘F, Terminal ⌘J.
- **Code session**: header (env icon, title, `…` menu: rename, pin, archive, delete, reveal in Finder, copy session id) and right-side buttons (details panel, share/export, side-panel toggle).
  Transcript: user bubbles; assistant prose; **tool lines** (`Bash  git push …  ▸` collapsed, expandable to output; Edit/Write show file path + diff; Read/Glob/Grep one-liners);
  permission prompt card (Allow once / Always allow / Deny); `View changes` banner when files changed.
  Composer area has a status bar: `NN% context` ring + `Compact` button; input `Type / for commands`; slash-command menu
  (`/model`, `/effort`, `/plan`, `/compact`, `/clear`, `/rewind`, `/fork`, `/mcp`, `/plugin`, `/focus`, `/btw` side question…); `+` menu (Add files or photos ⌘U, Add folder, Slash commands, Plugins ›);
  bottom: model · effort · permission mode.
- **Right side panel** (tabbed, collapsible, ⌘.): tabs **Changes** (git status + unified diff per file), **Browser** (back/reload/URL bar + `<webview>`), **Files** (filterable tree of cwd, click opens read-only viewer),
  **Terminal** (xterm.js on a pty), plus `+` to add a tab. In an active session the panel's default tab is **Details**: Environment (folder, branch, Instructions, Memory),
  Context (usage bar + breakdown: Messages / System prompt / Tools / Memory & instructions / Free space, Auto-compact threshold), Connectors/MCP (n ready), Changes (list + `Create PR`).
- **Search modal** (⌘K "Search or start a session", ⇧⌘K "Search"): tabs All · Chats · Code · Projects; sections Recents / Actions (New chat, New Code session); preview card; footer key hints (Esc close, ←/→ change type, / filters, ⌥↵ actions, Tab compose).
- **Quick Entry window**: tiny frameless always-on-top input; Enter sends the prompt to a new chat in the main window; Esc dismisses.

### Menu bar (exact structure from the live app; shortcuts in `shared/shortcuts.ts`)
- **Nimbus**: About Nimbus · — · Settings… ⌘, · Check for Updates… · — · Services · — · Hide Nimbus ⌘H · Hide Others ⌥⌘H · Show All · — · Quit Nimbus ⌘Q
- **File**: New Chat/Session ⌘N · New Window ⌥⌘N · New Side Chat · — · New Project… · New Section… (omit if unsupported) · — · Open File… ⌘O · Open Folder… ⇧⌘O · Reopen Closed Session ⇧⌘T · — · Close Window ⌘W · Close All ⌥⌘W
- **Edit**: Undo · Redo · — · Cut · Copy · Paste · Paste and Match Style · Delete · Select All · — · Find ▸ (Find… ⌘F · Find Next ⌘G · Find Previous ⇧⌘G · — · Find in Files…) · — · AutoFill? (omit) · Start Dictation… · Emoji & Symbols
- **View**: Command Palette… ⌘K · Hide/Show Sidebar ⌘B · Hide/Show Side Panel ⌘. · — · Show Changes ⇧⌘D · Show Browser ⇧⌘B · Show Files ⇧⌘F · Show Terminal ⌘J · Show Side Chat ⌘; · Close Pane ⌘\ · — · Split View ▸ (New Session on the Right ⌃\ · New Session Below ⌃- · — · Focus Next/Previous · — · Move Left/Right/Up/Down · — · Close Split View ⌃W) · — · Actual Size ⌘0 · Zoom In ⌘+ · Zoom Out ⌘- · — · Reload ⌘R · — · Enter Full Screen ⌃⌘F
- **Go**: Back ⌘[ · Forward ⌘] · — · Chat · Code · — · Previous Session ⇧⌘[ · Next Session ⇧⌘] · Next Waiting Session ⇧⌘J · — · Search… ⇧⌘K
- **Window**: Minimize ⌘M · Zoom · — · Show Main Window · — · Bring All to Front
- **Help**: Nimbus Help · Keyboard Shortcuts ⌘/ · View Changelog · — · Troubleshooting ▸ (Show Logs in Finder · Copy Installation ID · Generate Diagnostic Report · — · Reset Window Position · Enable Developer Mode… (toggle devtools) · Disable Hardware Acceleration · — · Import Code CLI Sessions… (omit) · Clear Cache and Restart · Reset App Data…) · — · Get Support · Send Feedback… · — · Usage Policy · Privacy Policy · Terms of Service (open the project README / about URLs; keep as `openExternal` to placeholder URLs defined in one constant)
Implementation note: every menu click that affects the UI is sent to the renderer as `MenuAction {id}` (ids = `shared/shortcuts.ts` ids). Accelerators come from `accelFor(id, config.desktop.shortcuts)`; rebuild the menu when config changes.
Split View: implement as a documented no-op? NO — either implement (two session panes) or omit the submenu. Omit if not done.

### Settings (modal over the window, NOT a separate window) — rail + content
Modal ≈ 1020×775 (min), header `Settings` + close ✕; left rail (≈220px): search box, then groups separated by dividers:
`Account · Providers · Usage` | `Appearance · Your Nimbus · Capabilities · Notifications · Privacy · Wellbeing` | `Plugins · Code` | `Desktop app` ; footer `API keys ↗` (jumps to Providers).
(The reference has `Billing`; Nimbus has no billing, so **Providers** takes that slot — it holds the provider URLs/keys/models UI that exists today.)
Rail search filters pages and rows. Remember last page. Rows are `title + description` on the left, control on the right; sections have headings; some rows have a `Local only` pill.
Every control below must persist into `AppConfig` (see `shared/types.ts`) and have its effect:

- **Account**: Name (→ profile.name; greeting + system prompt), "Where you're connected": list of providers with status; Data section: Export conversations, Delete all conversations, Reset app data.
- **Providers**: the four provider cards (Base URL, API key (masked, Broadcast mode hides), Load models, Test connection, default model) + "Default provider/model/effort/permission" (→ config.defaults).
- **Usage**: local token usage computed from saved conversations (≈ chars/4 when the server reports none; use `Conversation.usage` when present): This week bar vs. total, per provider/model table, per-day mini chart, today/7d/30d, "Largest conversations". No fake plan limits.
- **Appearance**: General — Theme (system/light/dark icon segmented), Interface font (system/serif/mono), Response font (match/…), Transcript width (narrow/normal/wide), Zoom (75–150%). Accessibility — Motion (system/reduce/full), Contrast (system/more/normal), Popups (auto-dismiss/persist), Dynamic conversations, Scroll to bottom on send, Single-key shortcuts. Code — Light theme + Dark theme pickers with live diff preview card, Code font (free text), Code font size.
- **Your Nimbus**: Instructions textarea (→ system prompt for every chat/session). Memory — Use memory, Search and reference chats, Generate memory from chats, Include sensitive topics, **Nimbus's memory** list (add/edit/delete items → injected into system prompt), Import memory (paste/markdown), Export memory (.md).
- **Capabilities**: Artifacts (Preview button on html/svg blocks), Tools Nimbus can use (Files, Shell, Browser/fetch tools — gate the agent), Allowed websites (manage list), Keep cookies (until quit/forever/per session), Auto-open files Nimbus writes, MCP summary.
- **Notifications**: Push — Finished responses, Questions and permission requests, Scheduled tasks, Code session updates, Code permission requests, Projects. On this computer — Permission requests / Questions / Task complete = Off | When unfocused | Always. Notification sound (System/Chime/None), Draw attention (Dock bounce). If macOS notifications are off, show a notice + "Open System Settings" (`x-apple.systempreferences:com.apple.preference.notifications`).
- **Privacy**: statement (nothing leaves the device except prompts to the chosen provider), Save chat history on this Mac, Telemetry = never (info row), Export data, Delete all conversations, Delete memory.
- **Wellbeing**: Break reminders (off / every 30/45/60/90 min → notification), Quiet hours (weekday chips S M T W T F S + from/to time; suppresses notifications and sound).
- **Plugins**: filter box + `All | Connectors | Skills` segmented + sort; sections `In this project`, `Active`, `Not active`; rows (icon, name, badges `Local MCP server` / `Skill` / `Installed locally`, `…` menu, Enable/Disable). MCP servers: add (name, command, args, env), edit, remove, enable/disable, live status + tool count (`api.mcpList/mcpApply`). Skills: list from `api.skillsList()` with enable toggle (config.capabilities.disabledSkills), `Open skills folder`. `Find and add more plugins →` opens docs URL.
- **Code**: Your setup (Personal instructions → opens Your Nimbus, Auto memory, Output style default/concise/explanatory/learning, settings file: `Open config file` reveals nimbus-config.json). Code sessions: Branch prefix, Label sessions by status, Default transcript view (Normal/Focus/Thinking/Verbose), Code theme and font → "Open Appearance", Dynamic workflows, Prompt suggestions, Summary and next steps, When you ask for an unrelated task (Ask me/Ignore/New chat), Max agent steps. Pull requests: Open PRs automatically (uses `gh`), Open as draft, Auto-fix PRs (omit unless implemented), Auto-archive after merge/close (omit unless implemented). Tools: Browser tools, Auto-open files, Keep cookies, Allowed sites. Local development: Allow bypass-permissions mode (⚠ warning), Archive inactive sessions (Never/7d/30d), Worktree location (Inside project / Home), Trusted folders (manage). Sleep: Keep computer awake while a session runs, …on battery power.
- **Desktop app**: version, Release channel (display), Run on startup, Quick access shortcut (Tap Option twice / ⌘⇧Space / ⌃Space / None), Keyboard shortcuts → sub-page (search, "Changed" filter, Recommended + All shortcuts by group, record-new-shortcut pencil, reset), Menu bar item toggle, Ask where to save downloads, Storage (size) + Storage folder (Change…), Trusted folders (manage), Broadcast mode (hide keys/name), Open links in built-in browser, Enter sends message vs. Enter starts a new line, Hardware acceleration (needs restart + Restart now), Extensions (omit).

### Behaviours that must be real
Providers streaming (exists) · real Stop (exists) · system prompt from settings (exists in `src/lib/systemPrompt.ts`, extend with yourNimbus.instructions, memory items, outputStyle, defaults) ·
agent loop with tool calling (Code) · permissions (Manual asks; Auto runs inside trusted folders and asks for risky things; bypass disables asks) · git status/diff/worktree/PR via `git`/`gh` CLIs ·
pty terminal · MCP stdio client · skills discovery · notifications honoring quiet hours · keep-awake · tray · quick entry · deep links · login item · hardware-acceleration flag · zoom.

## Lane ownership (parallel work; do not edit files you do not own)
- **Lane 0 – primitives/theme** (designer): `src/styles/tokens.css`, `src/components/common/**` (Modal, Popover, Menu(+submenus, checkmarks, keyboard nav), Toggle, Segmented, Select, Button, Tooltip, Badge, Row/Section primitives, Kbd, SearchInput). Must finish first.
- **Lane A – Settings** (designer): `src/components/settings/**`, `src/styles/settings.css`. Deletes `src/components/Settings.tsx`. Exports `SettingsModal`.
- **Lane B – Shell & Chat** (designer): `src/App.tsx`, `src/main.tsx`, `src/components/shell/**`, `src/components/chat/**`, `src/styles/globals.css`, `src/styles/shell.css`, `src/lib/{appearance,systemPrompt,chime,markdown}.ts(x)`; removes old `src/components/{Sidebar,ChatView,Composer,Message,TypingIndicator}.tsx`. Hosts `SettingsModal`, `CodeMode`, `QuickEntry`.
- **Lane C – Code mode** (designer): `src/components/code/**`, `src/styles/code.css`. Exports `CodeMode`, `CodeSidebarSection` (see interfaces below).
- **Lane D – main process** (fixer): `electron/**` (main, preload, agent, services, providers, menu), `package.json` scripts only if needed. Implements every method in `src/types/preload.d.ts`.

### Interfaces between lanes
```ts
// Lane A
export function SettingsModal(props: { open: boolean; onClose(): void; config: AppConfig; onConfigChange(next: AppConfig): void; initialPage?: string }): JSX.Element
// Lane C
export interface CodeModeProps {
  config: AppConfig
  session: Conversation | null               // null → "New session" screen
  sessions: Conversation[]                   // all code sessions (for folder list / env picker)
  models: Record<string, string[]>           // providerId → model ids (already loaded by shell)
  sidePanelOpen: boolean
  onSidePanelOpenChange(open: boolean): void
  paneRequest: { tab: 'details'|'changes'|'browser'|'files'|'terminal'; nonce: number } | null  // menu/shortcut asks to focus a tab
  onCreateSession(init: { cwd: string; title?: string; worktree?: boolean; prompt?: string }): Conversation   // shell persists + activates
  onSessionChange(next: Conversation): void  // shell persists
  onConfigChange(next: AppConfig): void
  onOpenSettings(page?: string): void
  onRequestModels(providerId: string): void
}
export function CodeMode(props: CodeModeProps): JSX.Element
// Sidebar (Lane C renders the folder tree; Lane B places it)
export function CodeSidebar(props: { sessions: Conversation[]; activeId: string | null; pinnedFolders: string[]; onSelect(id: string): void; onNew(): void; onDelete(id: string): void; onPin(id: string, pinned: boolean): void; onRename(id: string, title: string): void }): JSX.Element
// Lane B
export function QuickEntry(): JSX.Element            // rendered when location.search has view=quick
```
Session data model: a Code session is a `Conversation` with `mode:'code'`, `cwd`, optional `worktree`, `permissionMode`, `effort`, `status`.
Tool call history is stored on assistant messages (`toolCalls`) and `role:'tool'` messages.

## Verification (every lane)
Typecheck passes for your files. Final integration is done by the orchestrator with a CDP-driven e2e test (launch packaged app with
`--remote-debugging-port`, drive the UI, screenshot, compare against `docs/reference/`).

## Agents (read `docs/AGENTS-SPEC.md`)
The Code-mode agent and its subagents (`Agent` tool: general-purpose / Explore / Plan / fork / custom markdown agents), plan mode, AskUserQuestion, todo/task lists, background tasks and slash commands must match the reference engine. Lane D implements the engine; **Lane C renders agent cards, plan/question cards, todo lists, slash commands (§4–§5 of the agents spec)**; **Lane A adds an `Agents` filter to Settings > Plugins**; Lane B hosts them.
