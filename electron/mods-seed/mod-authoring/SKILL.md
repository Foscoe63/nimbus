---
name: mod-authoring
description: Create, edit, port or publish a Nimbus mod — a Claude Code-format mod (panels, status text, slash commands, hooks around chats). Use when the user asks to make, change, install or port a mod. Nimbus mods live in ~/.nimbus/mods; Claude Code and GrizzyCode mods are discovered read-only.
---
# Making a Nimbus mod

**Where it goes.** Create every new mod in `~/.nimbus/mods/<name>/`. Never write into `~/.claude/plugins`, a marketplace folder or another mod's folder, and never edit a mod that came from Claude Code or GrizzyCode in place — copy it into `~/.nimbus/mods/<name>/` first (that copy is the port; the user can also press **Port to Nimbus…** on the mod's card in Settings → Mods). Names are lowercase letters, digits and single dashes (`my-mod`) and must not match an existing mod.

**Never use Claude Code's folders or commands for a Nimbus mod.** It is not installed with `claude plugin install` / `claude plugin marketplace add`, and nothing it creates or saves goes under `~/.claude`. Writing the folder in `~/.nimbus/mods/<name>/` *is* the install.

**Porting a Claude Code / GrizzyCode mod.** Copy its folder into `~/.nimbus/mods/<name>/` (skip .DS_Store, node_modules, .git). Copy the code as-is: at runtime Nimbus shows the mod its root under `~/.claude/mods/<name>/` and maps the paths it computes back to Nimbus's folders — `~/.claude/mods/switches.json` and `.open-*` requests go to `~/.nimbus/mods/`, `~/.claude/mods-data/*` to `~/.nimbus/mods-data/*`, `~/.claude/mods-logs/*` to `~/.nimbus/mods-logs/*`, and a listing of `~/.claude/mods` includes Nimbus's and GrizzyCode's folders. So a Claude mod runs unmodified, including mods that find their home by cutting `$.plugin.root` at `/.claude/` and the `/mods` switchboard, which reads and writes `switches.json`. Only rewrite a hardcoded `~/.claude/...` path string in the code if the mod has one outside those conventions — point it at the `~/.nimbus/...` equivalent. After copying, tell the user to turn the mod on (or press Reload) in Settings → Mods.

**Layout** (the same format Claude Code uses):

```
<name>/plugin.json  (native Nimbus form, marked "nimbus": true; Nimbus also reads the legacy <name>/.claude-plugin/plugin.json)   {"name": "<name>", "version": "0.1.0", "description": "..."}
<name>/hooks/hooks.json             {"modules": ["./register.tsx"]}
<name>/hooks/register.tsx           export const register = (on) => { ... }
```

Easiest start: the user presses **Settings → Mods → New mod…**, which scaffolds all three files. Then edit `hooks/register.tsx`.

**Hooks.** `on('<event>', [matcher], async ($, e, next) => result)`. Events: `session.start`, `prompt.submit`, `prompt.compose`, `command.run`, `tool.call`, `turn.start`, `turn.step`, `turn.complete`, `ui.render`, `ui.press`, `ui.close`. Call `await next(e)` to continue the chain, or return a value to answer. Register a slash command in `session.start` with `$.command.register({ name, description })` and answer it with `on('command.run', { command: name }, ...)` returning `{ text }`. Draw UI in `ui.render` with `{ Box, Text, Button, Input, Select, Link, Code, Markdown } = $.ui.resolve(e)` (`AbovePrompt` is the band above the prompt; `Pane` is a side pane opened with `$.ui.open({ id, title })`).

**The `$` object.** `$.ui` (toast, status, ask, notify, open, close), `$.session` (id, cwd, messages, turns, model, usage), `$.model` (complete, fork, classify), `$.fs` (read, write, list, exists, stat), `$.process.run([argv])`, `$.store` (get, set, delete, keys; per mod), `$.state` / `atom`, `read`, `update` from `'claude-code'`, `$.clock` (after, every, sleep), `$.command`, `$.tool.register` (tools appear as `mcp__<mod>__<tool>`), `$.mcp.call`.

**Limits.** The code runs in a sandbox: no Node, no `process`, no `require`, no `eval`, and no package imports (only relative files and `'claude-code'`). TypeScript and JSX are fine. A hook that runs longer than 15 s is skipped.

**After writing.** Tell the user to open **Settings → Mods**, press **Reload** (or turn the mod on; they confirm a warning). A mod that fails to load shows its error on its card.

**Sharing.** **Export .zip** makes a file anyone can install with *Install from folder or .zip…*. **Publish…** copies the mod into a marketplace folder the user chooses and adds it to `.claude-plugin/marketplace.json`; the result shows the two Claude Code lines to install it (`/plugin marketplace add <folder>`, `/plugin install <name>@<marketplace>`). Only publish when the user asks, and into the folder they name. **Port to Nimbus…** (on Claude Code/GrizzyCode mods) copies the mod into `~/.nimbus/mods/` so it can be edited and deleted here.