# Mods in Nimbus — how they work, and how Claude Code mods became Nimbus mods

## What a mod is

A **mod** is a function-hook plugin in the Claude Code mod format: a folder with
`.claude-plugin/plugin.json` (`name`, `version`, `description`, optional `userConfig`),
`hooks/hooks.json` (`{"modules": ["./register.tsx"]}`), and a hooks module exporting
`register(on)`. Inside, `on(event, [matcher], async ($, e, next) => result)` hooks chat
events; `$` is the app (`$.ui`, `$.session`, `$.model`, `$.fs`, `$.process`, `$.store`,
`$.state`, `$.clock`, `$.command`, `$.tool`, `$.mcp.call`, `$.agent.spawn` / `$.agent.register`).

**API contract:** the event and `$` namespace lists live in `shared/modContract.ts` (`MOD_API_VERSION`).
Within a major version they are additive only: entries may be added, never renamed or removed, and
`tests/run.mjs` fails if this document stops describing one. Events: `session.start`,
`prompt.submit`, `prompt.compose`, `command.run`, `tool.call`, `turn.start`, `turn.step`,
`turn.complete`, `ui.render`, `ui.press`, `ui.close`. UI is drawn as element trees
(`Box/Text/Button/Input/Select/Link/Code/Markdown`) and painted by the host app.
Mod code runs sandboxed (one worker thread per mod, `vm` context, no Node/`process`/
`require`/`eval`, sucrase transpiles TSX; 15 s hook timeout).
`tool.call` receives structured tool results (`Read` as `{ type: 'text', file: { filePath,
content, numLines, startLine, totalLines } }`, `Bash` as `{ stdout, stderr, interrupted }`,
other tools as text blocks) and a mod that rewrites `result`/`text` (like Input Router's notes)
has its rewrite delivered to the model.

## Where mods live

- **Nimbus (native, editable/deletable here):** `~/.nimbus/mods/<name>/`, data in
  `~/.nimbus/mods-data/<name>/` (or `$.store`), logs in `~/.nimbus/mods-logs/`.
  Enablement is `modsEnabled` in `nimbus-config.json`; the `/mods` switchboard's
  `switches.json` lives in `~/.nimbus/mods/switches.json`.
- **Claude Code (discovered read-only):** `~/.claude/plugins/installed_plugins.json`
  installs and `~/.claude/mods/`.
- **GrizzyCode (discovered read-only):** `~/.GrizzyCode/mods/`.

Settings → Mods lists all three sources. Turning a mod on asks first (mods are
programs: they can read/write files, run commands and see conversations).
**Port to Nimbus…** copies a Claude/GrizzyCode mod into `~/.nimbus/mods/` so it can be
edited and deleted here; the original is untouched. New mod… scaffolds a starter mod;
Install from folder or .zip copies one in; Export .zip / Publish… (marketplace folder +
`marketplace.json` entry, with Claude Code install lines) share it; Show folder reveals
`plugin.json`; Reload re-reads the folder after edits.

## How unmodified Claude mods run

Claude mods find their shared home by cutting `$.plugin.root` at `/.claude/` and then
using `~/.claude/mods/switches.json`, `~/.claude/mods-data`, `~/.claude/mods-logs` and
listing `~/.claude/mods`. The Nimbus host therefore *shows* every non-Claude mod its
root under `~/.claude/mods/<folder>` and maps those paths back to the real folders:
switches/`.open-*` → `~/.nimbus/mods/`, mods-data → `~/.nimbus/mods-data/`,
mods-logs → `~/.nimbus/mods-logs/`, mods-state → `~/.nimbus/mods-state/`, handoffs →
`~/.nimbus/handoffs/`, and a listing of `~/.claude/mods` merges Claude's own folders with
Nimbus's and GrizzyCode's (both manifest layouts count: root `plugin.json` for native mods and
`.claude-plugin/plugin.json` for legacy mods). `process.run` maps `~/.claude/mods` to
`~/.nimbus/mods` too, so legacy mods never create a `~/.claude` folder. Claude mods run unmodified — including
Ben's mods (brain-dump, cache-clock, chat-inventory, the `/mods` switchboard itself),
which were verified live in Nimbus. Genuine Claude Code mods keep their real paths.

## Claude.app itself (REA findings)

REA analysis of `/Applications/Claude.app/Contents/Resources/app.asar`
(sha256 `7ab987ed…`, structure-only run; several largest chunks hit REA resource
limits) found **no Mods host in the desktop shell**: no `AbovePrompt`,
`switches.json`, `.claude/mods` or `prompt.submit` matches in the application graph,
and no mods IPC channels surfaced. Mods are a **Claude Code engine** feature —
the desktop app delegates Code sessions to the engine, which owns the mod hooks,
the on-disk layout above, and what `/mods` does in a session. GrizzyCode's
`src/main/mods/` (host/worker/author/glue) is a working reimplementation of that
engine feature, and Nimbus's port follows it (same discovery, sandbox, `$` surface
and lifecycle), adapted to Nimbus's config, providers, MCP manager and agent loop
(`prompt.submit`/`prompt.compose`/`tool.call`/`turn.*` wired into `run.ts`/`loop.ts`,
mod tools as `mcp__<mod>__<tool>`).

## Creating / editing / deleting

- **Create:** Settings → Mods → New mod…, or ask Nimbus (the bundled
  `mod-authoring` skill in `~/.nimbus/skills/` teaches the format and the porting
  recipe; the system prompt carries the locations too).
- **Edit:** change `hooks/register.tsx` in `~/.nimbus/mods/<name>/` (Show folder),
  then Reload on the card. Claude/GrizzyCode originals are never edited in place —
  Port first.
- **Delete:** Delete on a Nimbus card removes `~/.nimbus/mods/<name>/`.
## Migrating a mod to native Nimbus form

**Migrate to Nimbus…** on a mod card (Settings → Mods) rewrites a Claude Code mod so it no longer depends on
Claude Code at all. If the mod lives in Claude Code's or GrizzyCode's folders, it is first copied into
`~/.nimbus/mods/` (the original is never touched); a mod already in Nimbus's folder is rewritten in place.
The rewrite moves the manifest from `.claude-plugin/plugin.json` to a root `plugin.json` marked
`"nimbus": true`, changes the engine import from `'claude-code'` to `'nimbus'`, and rewrites every
`/.claude/` path and `CLAUDE_CODE_*` env name the mod computes to its `/.nimbus/` / `NIMBUS_*` form.
The mod's own logic and words are unchanged (including any CLAUDE.md/AGENTS.md handling).

The host runs a migrated mod from its real folder: `$.plugin.root` is the real `~/.nimbus/mods/<name>`,
so no `~/.claude` path mapping is involved, and the mod works with `~/.claude` absent. Unmigrated mods
keep the legacy layout and the mapping described above. New mods created in Nimbus are born native, and
`Publish…` synthesizes the legacy manifest in the staged copy so Claude Code marketplaces still accept it.

## Transcript masking (ui.render message hooks)

Mods can hook `ui.render` for `UserMessage`, `AssistantMessage`, `CommandOutput`,
`ToolUse`, `ToolResult` and `ToolGroup` rows and answer with rewritten engine props
or a full element tree. Nimbus paints those in Chat and Code: user/assistant rows,
system/command-output lines, and tool input/output details — display only, stored
conversations keep the real text. Streaming rows mask once they settle; a mod state
change (dirty broadcast) invalidates and redraws them. Screen-Share Mode
(\`~/.GrizzyCode/mods/screen-share\`) works end-to-end this way, including masking
tool input objects: the worker re-homes host-cloned objects into the sandbox realm
(JSON round-trip inside the vm context) so in-mod prototype checks behave as they do
in Claude Code.
