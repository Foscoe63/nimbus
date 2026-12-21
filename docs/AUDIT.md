# Parity audit — reference app vs Nimbus (second pass)

Method: REA extraction/inventory of the reference Electron app (ASAR) and its bundled agent engine binary
(Bun standalone: tool schemas from SDK typings, built-in agent prompts and behaviour strings probed in the binary),
live menu-bar dump + window captures, diffed against Nimbus source (`electron/**`, `src/**`, `shared/**`).
Product copy in Nimbus is original; reference prompts were read for behaviour, not copied.

## Agents / sub-agents

| Area | Reference | Nimbus | Verdict |
|---|---|---|---|
| Main loop | Streaming tool loop, parallel calls, abort, max steps, auto-compact | Same architecture in `electron/agent/loop.ts` | Equal shape |
| Built-in types | general-purpose, Explore, Plan, fork, **statusline-setup** | general-purpose, Explore, Plan, fork | Near — statusline-setup missing (Nimbus has no statusline; agent writes a script+config, low value) |
| Custom agents | Markdown agents (user/project/plugin), frontmatter name/description/tools/model | Markdown agents in `~/.nimbus/agents`, `<cwd>/.nimbus/agents`, project>user>builtin | Equal (plugin-sourced agents not supported) |
| Explore/Plan read-only | Prompt-enforced + no edit tools | Tool filtering + read-only Bash allowlist in code | Equal (arguably stricter) |
| Background agents | run_in_background, hand-back between tool calls, GetTask/TaskStop | Same, cap 4 concurrent | Equal |
| Teams | Named teammates, SendMessage, shared task list, team_name | Named teammates persist per run, SendMessage resume + parent-mediated relay, shared tasks | Near — no autonomous teammate-to-teammate messaging, no cross-session teams |
| ListAgents tool | Yes | No (registry internal only) | Missing (small) |
| Plan mode | Enter/ExitPlanMode, approval card, read-only enforcement | Same (`mode` event, `respondPlan`) | Equal |
| Permission modes | default, acceptEdits, auto (+classifier), bypassPermissions, dontAsk, plan, bubble | manual, auto (+classifier), bypass, plan; subagents also acceptEdits/dontAsk/bubble semantics in `permissions.ts` | Near — no top-level acceptEdits/dontAsk pickers in UI |
| Classifier | Model-based safety check in auto mode | Model oneshot classifier, hard denylist absolute | Equal shape, unproven quality vs theirs |
| Bash sandbox | `sandbox-exec` Seatbelt profiles; `dangerouslyDisableSandbox` param; strict mode blocks instead of asking | None — commands run unsandboxed | **Missing (real gap)** |
| Hooks | 21 events: PreToolUse, PostToolUse, UserPromptSubmit, SessionStart, SessionEnd, Stop, StopFailure, SubagentStart, SubagentStop, Notification, PermissionRequest, PreCompact, PostCompact, Setup, CwdChanged, FileChanged, TaskCreated, TaskCompleted, InstructionsLoaded, Elicitation | 7 events: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, SubagentStart, SubagentStop, Stop | Partial (7/21) |
| Project memory | CLAUDE.md hierarchy + .claude/rules + auto-memory files (typed, indexed) | AGENTS.md/CLAUDE.md/.nimbus hierarchy cwd->git-root->user, 32k cap; memory items in config, memory_* tools (root only, 500-char items) | Near — no rules files, no file-backed typed memory, no memory consolidation |
| Goal stop-check | SetGoal/GetGoal/PauseGoal + evaluator | Same tools + evaluator (cap 10) | Equal shape |
| Compaction | Auto-compact with memory-snapshot hygiene rules | Summarizer oneshot at 80%, middle-omission fallback | Near |
| Workflow | JS orchestration scripts, resumeFromRunId, background subagents | Child-process agent/parallel/phase/log; resume errors clearly | Near |
| MCP | Tools, resources, prompts, tasks (async), elicitation, dynamic refresh | Tools, resources, prompts (as skills); no MCP tasks/elicitation | Near |
| Tool count | 98 tool names in SDK typings | 38 built-in + dynamic MCP tools | Reference count inflated by cloud/computer-use/artifacts/runner tools (see below) |

Reference-only tool families (not applicable or not built): Artifact*/DesignSync (cloud artifacts), self_hosted_runner_* (managed agents infra),
RemoteTrigger/FetchInboxMessage/SendToProject (cloud sessions), request_computer/OfferChromeSetup (computer use / Chrome),
McpTask* (async MCP tasks), PushNotification/ReadNotifications (notification centre), Poll/EndConversation/Yield/WrapUp (session lifecycle),
ListPlugins/SearchPlugins/PublishPlugin/SuggestPluginInstall (plugin marketplace), SendFeedback/ShareOnboardingGuide (account).

## App shell

| Area | Reference | Nimbus | Verdict |
|---|---|---|---|
| Modes | Chat + Code, segmented switch | Same | Equal |
| Sidebar | Pinned, Folders+Recents (Code), Recents/Show all (Chat), library/explore/search, account menu | Same, incl. CodeSidebar folder tree | Equal |
| Search | Cmd+K modal, tabs, preview, actions | Same | Equal |
| Quick Entry | Global shortcut window ("tap Option twice") | Same; option-twice approximated with Alt+Space (Electron limitation) | Near |
| Windows | Main, Quick Entry, About, Find-in-page, file viewer, design, extension, config-template, buddy (hardware), emulator, frame/artifact, local-exec consent | Main, Quick Entry; find bar, file viewer pane and about panel are in-window | Partial — separate-window set not replicated (most are cloud/artifact features) |
| Menu bar | Nimbus/File/Edit(+Find)/View(+Split View)/Go/Window/Help(+Troubleshooting) | Same except Split View submenu omitted | Near |
| Tray, deep links, login item, zoom, keep-awake, Dock bounce, notifications | All present | All present | Equal |
| Cowork VM / WSL / Remote Control / cloud environments / SSH folders | Present (VM sandbox for agents) | Absent — agents run directly on the host with permissions+sandbox(none) | Missing by design (local app) |

## Settings

Reference pages: Account, Billing, Usage, Appearance, Your Claude (instructions+memory), Capabilities (voice, Chrome,
computer use, connectors, 1Password, Claude Science), Notifications (push+email+on-device), Privacy (cloud data controls),
Wellbeing (break reminders, quiet hours), Plugins, Code (incl. cloud environments, Remote Control, sandbox, worktrees,
folders), Desktop app (Cowork VM/disk, WSL, extensions, dictation shortcuts, data folder, trusted folders, broadcast).
Nimbus: Account, Providers (replaces Billing), Usage (local estimates), Appearance, Your Nimbus, Capabilities (tool gating,
allowed sites, cookies, MCP), Notifications (push-local + on-device), Privacy (local), Wellbeing (same), Plugins
(MCP/Skills/Agents), Code (project memory, hooks config, classifier, worktrees, folders, sleep), Desktop app (startup,
quick shortcut, storage, broadcast, shortcuts recorder, HW accel). Keyboard shortcuts editor present.
Missing UI: hooks editor, sandbox toggles, voice/dictation, computer-use permissions, connector marketplace.

## Verdict

Agents/sub-agents are **not fully equal**. The core loop, tool repertoire for coding, built-in agent types, plan mode,
permissions, teams, workflow, LSP and MCP are behaviorally replicated and test-proven (57/57 mock checks + 7/7 packaged E2E).
The remaining engine gaps are: Bash sandboxing, 14 missing hook events, ListAgents/PushNotification tools, file-backed typed
memory, and top-level acceptEdits/dontAsk modes. App-level gaps (Cowork VM, cloud sessions/environments, computer use,
Chrome, artifacts/design, plugin marketplace, buddy hardware, iOS simulator) are out of scope for a local-model app and
were deliberately not faked. Model quality still depends on the configured provider.
## Addendum — second pass (all closable engine gaps closed)

- Bash sandbox: Seatbelt via sandbox-exec, config code.sandbox off|sandbox|strict (default off), dangerouslyDisableSandbox param with permission prompt, strict denies network. Verified: real block of write outside cwd, inside-cwd write allowed.
- Hooks: all 21 events wired (SessionEnd, StopFailure, Pre/PostCompact, PermissionRequest, Notification, TaskCreated/Completed, FileChanged, InstructionsLoaded, Setup, CwdChanged, Elicitation + original 7). Proof fires all 15 newly wired events.
- ListAgents, PushNotification, ReadNotifications tools added (notification history in host, quiet-hours aware delivery).
- Top-level acceptEdits/dontAsk permission modes supported end-to-end (engine + Code picker UI).
- File-backed auto-memory: memory_write writes <userData>/memory/<cwd-slug>/<id>.md + MEMORY.md index; loader injects index; config mirror retained.
- statusline-setup built-in agent added.
- Verification: tsc web+node exit 0; dist:app clean; packaged CDP E2E 7/7 (agent offers 41 tools); Lane D mock proof 69/69.
- Still out of scope by design: Cowork VM/cloud sessions/computer-use actions/plugin marketplace/buddy hardware/remote isolation/workflow resume (clear errors where invoked). Model quality depends on configured provider.

## Addendum 2 — residuals pass (local equivalents)

- Model ceiling: tool-call repair rounds (invalid JSON -> correction -> retry, notice on success), auto-best-model ranking when no model chosen (code.autoBestModel), effort/thinking budgets. Frontier quality still requires a frontier model connected (Anthropic key / OpenRouter-class provider via Custom).
- Cowork: isolated workspaces (<userData>/cowork/<sessionId>/{work,home}, git worktree or rsync), sandboxed HOME + Seatbelt composition, Apply changes back via coworkApply; New Session checkbox + session banner/Details UI.
- Remote/cloud: SSH environments (config.code.sshHosts; cwd ssh://host/path routes Read/Write/Edit/Glob/Grep/Bash over ssh/scp/rsync) and subagent isolation:'remote' with sync-back. No Anthropic cloud exists to connect to; SSH is the functional equivalent.
- Computer use: computer_click/drag/type/key/scroll/move/screenshot via compiled Swift CGEvent helper, gated by capabilities.computerUse + always-ask permission (kind 'computer'); osPermissions() reports Accessibility/Screen Recording (both granted on audit machine).
- Chrome: browser_click/type/evaluate on the built-in browser driver (hidden window CDP-less JS execution).
- Artifacts/design: Artifact preview pane (data-URL webview) for HTML/SVG from Files pane + tool lines; design-sync (cloud) not replicated.
- Plugin marketplace: local plugin registry (manifest dirs contribute skills/agents/MCP), enable/disable persisted, Settings UI. No remote registry server exists for a local app.
- Buddy hardware: webhook POSTs (run_started/finished/error, permission/question/plan pending, goal_met) to code.buddyWebhook.
- Workflow resume: journal-cached agent() results replayed on resumeFromRunId with zero provider calls.
- Teammate messaging: direct inbox delivery between teammates (parent gets a copy notice), wakes finished teammates.
- Nested memory: subdir instruction files load on demand mid-run after first touch of that subtree (16k cap).
- Verification: tsc web+node 0; dist clean; packaged E2E 7/7 (44 tools offered); Lane D mock proof 86/86.

## Addendum 3 — prompt depth / spillover / remote MCP closed

- Output spillover: results >30k chars written in full to <userData>/tool-outputs/<runId>/<callId>.txt; model gets head+tail+path and can Read-page the spill file without a permission prompt (loop.ts spillOrTruncate, deps.spillOutput). No more lossy middle truncation when spill is available.
- Remote MCP: streamable HTTP (session-id, MCP-Protocol-Version, JSON or SSE responses, GET notification stream) + legacy SSE transports; async tasks (poll tasks/get->tasks/result, McpTaskCheck/ResumePolling/ShowQuestion); elicitation inside runs via question events (accept/decline/cancel mapping); sampling via run provider/model oneshot; WaitForMcpServers, RefreshMcpTools, ListMcpResources{server?}, ReadMcpResource{server?,uri}, ReadMcpResourceDir{server,uri}, McpEvents (notification ring buffer with timed wait). Settings modal exposes Transport/URL/Headers with validation (Lane A).
- Prompt/model depth: expanded main prompt (spill paging, background etiquette, parallel batching, verification, git safety, delegation criteria, memory discipline, plan etiquette, root-cause recovery), richer tool descriptions, transient-error retry with backoff (max 3, pre-first-token; mid-stream restart only if nothing emitted), per-family context-window table for compaction, effort auto-escalation for large/complex prompts.
- Verification: tsc web+node 0; dist clean; packaged E2E 7/7 (51 tools offered); Lane D mock proof 100/100 incl. 120k spill round-trip, HTTP MCP + async task + elicitation (Paris) + sampling, legacy SSE; Lane A harness verified MCP modal save shapes + validation.
- Residuals that cannot be closed locally: frontier-model quality is provider-bound (connect Anthropic/OpenRouter-class endpoint for parity); Anthropic cloud/VM/marketplace servers do not exist for a local app to connect to; sampling only advertised while a run is active; stateless non-streaming MCP servers cannot push elicitation.

## Addendum 4 — Create menu parity, routines, Claude import, self-config, chat tools

- Create menu now matches reference: App, Website, Tool, Routine, Design, Project, More>{Doc, Slides, Sheet(Beta), Data, Whiteboard(Beta), Manage templates} — all functional (artifact kinds app/website/doc/sheet/data/tool seeded; Project/Design/Routine/Manage-templates wired).
- Routines: persistent scheduled tasks (cron/daily/weekly/interval), Library > Scheduled tab with template gallery (12 built-ins), New/Edit dialog mirroring reference (Name/Instructions/Model/Trigger/Repository), scheduler executes headlessly (auto mode) leaving results in a chat + notification. Verified: routineRunNow produced a conversation with assistant reply on disk.
- Templates: builtin per kind + custom from artifacts (save/delete), creation picker when customs exist.
- Import from Claude: merges MCP servers + hooks from claude_desktop_config.json / ~/.claude/settings.json / ~/.claude.json (deduped; verified live against this machine: 6 servers, 12 hooks, 16 skills discovered), ~/.claude/skills+agents discoverable (not deletable). Settings > Code > Import from Claude.
- Self-config: agent can Read/Edit nimbus-config.json and ~/.nimbus/** (reads trusted; writes prompt in manual, free in auto; never hard-denied); system prompt carries exact config paths + Claude config locations. Verified packaged: Read->Edit sequence changed profile name in config file.
- Chat mode tools: Chat now runs via agentRun chatMode profile (conversational prompt, chat-workspace cwd, files/browser/MCP tools per Capabilities, shell off), with persisted tool chips and inline permission/question/plan cards. Verified: chatMode system prompt has config path and no coding directives.
- Verification: tsc web+node 0; dist clean; installed /Applications; packaged E2E 7/7 (51 tools pre-Routines build; 86 IPC keys); Lane D proof 120/120; Lane B live-verified Create menu, template save/delete, routine RunNow, chat Read chip.

## Addendum 5 — multi-agent orchestration deep pass (v0.15.0, 2026-12-19)

Reference re-checked with REA against Claude Desktop 19.9903.1 (/Volumes/Storage/Claude.app). Beyond the Claude Code Agent/Task, SendMessage, ListAgents, Task* and shared team task board, the reference also exposes: background tasks pane states for local_agent/remote_agent/local_workflow/local_bash/in_process_teammate; dynamic workflows ON by default (enableWorkflows; approval card; phase/agent progress, background workflows, stop/view workflow, token/agent projections); teammates (in-process default, or tmux/iterm2) with mailbox and TeammateIdle hook; SubagentHandback; agent-action hooks; and Desktop side sessions (start_session/hand_off_to_session linked child Code sessions with names, fresh/fork context, worktrees, notes and auto-continuation).

Closed in Nimbus this pass:
- dynamicWorkflows default true; Agent tool call ids are the subagent ids (robust card linking, persisted snapshots); nested fork agents get a separate limiter + depth cap 2 (no pool deadlock); foreground/background agent stop works through AgentHost.stopTask handles/stopCallbacks.
- Workflow rewritten: parallel() agents actually run concurrently (parent no longer awaits spawnAgent inside its stdout line loop); phases stream as workflow_phase events and agents carry phase/callId; EPIPE guard when the child dies; journal resume replays cached agents with zero provider calls; run_in_background mode tracked as a BgTask (TaskGet/TaskStop, status done/error/stopped), result delivered into the parent on a later turn while root waits on ctx.bgJobs; Workflow now asks permission in manual mode (remembered/bypass allow).
- UI: WorkflowCard with phase groups, nested AgentCards, running/background/done/error/stopped states, agent progress counts, duration/tokens, stop button and result; persisted __wf/__subs snapshots; AgentCard shows @name, team and phase; SubagentStrip adds Stop all; Workflow tool description includes background mode and team options.
- Teams/tasks: prompt guidance for shared task board (TaskCreate, TaskUpdate owner/blockedBy, completion) and named teammates (name/team_name); child prompt includes teammate identity and task-board/message instructions; TaskUpdate TaskCompleted hook now fires only on transition to completed.
- Tests: tests/agentTeam.mjs drives the real agent loop and Workflow subprocess runner against a local scripted OpenAI-compatible provider (41 checks, wired into npm test): concurrent Agent calls, Workflow parallel()/phases/callId, journal resume, background+stopped Workflow, background Agent wait/delivery, fork nested agent, SendMessage teammate message + resume, team task owner/ListAgents, stop controls, permission policy.

Remaining reference-only: Desktop side sessions (start_session/hand_off_to_session real sidebar child sessions with auto-continuation), cross-session transcript/session-management MCP server, agent-action hook types, cloud/VM runners. Nimbus covers in-run delegation with subagents/teams/forks/background agents/workflows; side-session orchestration is a separate product layer not replicated in this pass.

## Addendum 6 — side sessions, cross-session tools, hook action types (v0.16.0, 2026-12-19)

- Linked side sessions (closes the Claude Desktop side-session gap): new core tools start_session, hand_off_to_session, list_sessions, read_transcript, get_session, send_message and stop_session. start_session creates a real linked Code conversation (sidebar row, title, linked short name, startedBy parent, fresh or forked parent history, background >=80 chars rule for fresh, worktree isolation by default in git repos / shared checkout with use_worktree:false, autonomous auto mode with approval-needed actions denied, depth cap 3). It runs headlessly in the main process with a SideTranscript reducer persisting messages/tool calls/status, shows live progress via conversations:changed, and broadcasts side-session:event on completion.
- Parent notes & auto-continuation: child final reports arrive as <side-sessions-event> notes; if the parent run is live the note is pushed into its inbox, otherwise the renderer appends a visible side-note message and auto-continues the parent session (or queues/injects if busy). Main-process fallback persists the note when no window is open. Renderer skips interruption recovery for running side sessions and shows linked badges/sidebar nesting/icons/@name; Composer stop aborts headless side runs via abortAgent(runId).
- Cross-session messaging/transcripts: send_message/list_sessions/read_transcript/get_session/stop_session resolve ids, linked short names and "parent"; read_transcript includes role/tool-call summaries with limit/before paging; messages to idle side sessions resume them headlessly in main and their new reports go back to the parent; messages to live sessions inject into the inbox; SendMessage also falls back to linked sessions when no in-run agent matches.
- Hook action types: HookConfig now supports type command | agent | prompt | http | mcp_tool with url/method/headers/body, tool/arguments, prompt/system/model, agentType/agentName/description/background; renderHookTemplate supports {{event}}, {{tool_name}}, {{agent_name}}, {{tool_result}}, {{prompt}}, {{json}}, {{tool_input}}, etc. runHooks dispatches all types fail-open; hookActions builds agent/prompt/mcp runtimes bound to the AgentInstance and registers via hookPayloadBase (runtime carried on an enumerable symbol so spread payloads keep it). Settings > Code hooks editor can add/show all action types; Claude config import maps action hooks.
- Verification: typecheck pass; tests/run.mjs 237/237; tests/agentTeam.mjs 53/53 (side transcript reducer, session tool validation/routing, permissions, agent-action hook end-to-end with background subagent, hook template); live Electron + mock OpenAI-compatible provider test verified start_session -> headless child with worktree -> sidebar nesting -> parent auto-continuation with <side-sessions-event> -> list_sessions/read_transcript -> send_message resuming idle worker and reporting back -> hand_off_to_session forked history/shared checkout -> second auto-continuation; 0 renderer exceptions. Built/notarized (submission a2eab917-10ee-4b4e-946b-97510f97f281 Accepted), installed 0.16.0, verify:release OK; packaged installed-app live side-session test 17/17 pass.
- Cloud/VM runner infrastructure remains Claude-specific external infrastructure with no local equivalent; Nimbus side sessions run locally in-process/headlessly with local git worktrees.

## Addendum 7 — built-in Local MLX provider (2026-12-20)

- Added built-in `localmlx` provider (OpenAI-compatible via managed `mlx_lm.server`, base URL `mlx://in-process`) modeled on GrizzyCode's built-in Local MLX, updated to latest mlx-lm 0.32.2 / mlx 0.33.0 APIs (Python >=3.11, uv `--python 3.12`, venv `mlx_lm.server` entry point instead of deprecated `python -m mlx_lm.server`, `-U mlx-lm` installs, `--max-tokens 8192`). Private runtime lives in `<userData>/mlx-runtime`; model bundles are scanned from Nimbus's `MLXModels`, GrizzyCode/GrizzyBot `MLXModels`, Hugging Face cache snapshots, LM Studio folders and custom folders (new pure `electron/services/mlxModels.ts`, includes shard-index completeness and non-MLX skipping).
- Settings → Providers → Local MLX card (new `MlxPanel.tsx`): runtime status/version, Install/Update runtime, model storage folder picker/default, extra scan folders add/remove/rescan, found models list, Hugging Face (mlx-community) search + download with progress bar; 31 new UI strings translated across all 16 locales.
- MLX request routing handles mlx_lm.server's requirement that the request `model` field be the local bundle path: `resolveMlxTarget` is used by Chat streaming (`providers/registry.ts`), agent/oneshot/artifact/compaction/mod paths (`agent/llm.ts`), and pre-resolved in the agent loop before the idle watchdog (`agent/loop.ts`). MLX server lifecycle stops on app before-quit and process exit; progress events flow over `mlx:progress`; locations patch persists through config `mlx.modelsDir`/`mlx.extraFolders`.
- Verification: typecheck pass; tests/run.mjs 250/250 (13 new MLX scan tests), tests/agentTeam.mjs 53/53; i18n coverage 0 hardcoded strings in 87 files; real runtime installed mlx-lm 0.32.2 + mlx 0.33.0 and served real downloaded models through registry.streamChat and streamOpenAITurn (tools forwarded; 0.5B model's tool JSON malformed by model itself); live dev Electron CDP in isolated HOME verified install runtime, HF search/download progress, Test connection, model selection, chat reply persisted with providerId localmlx, and server process stopped on quit; screenshot reviewed. Packaged dist:app build Developer-ID signed (not notarized; no notary env) installed to /Applications/Nimbus.app, asar sha256 76f673034d60a3a18afcfec5f013f44c434b9ac13f4e2857dfae01e0d1d204d0 matches dist; installed-app CDP smoke installed runtime to Ready · mlx-lm 0.32.2.
- Fix: Mods Show folder opened a nonexistent `.claude-plugin/plugin.json` for native Nimbus mods (manifest at root `plugin.json`), so nothing happened. `mods:reveal` now resolves the existing manifest per source and falls back to opening the mod root folder; Mods page surfaces errors. Typecheck + both test suites pass; rebuilt/installed app asar sha256 7010d6600c2329e449a5219b65432b7c084056d1d80b0294548aa8ad7f09b30d.

## Addendum 8 — mods deep dive (2026-12-20)

- Restored lost manifests for 11 installed mods in ~/.nimbus/mods (from matching local MacClean/.claude/plugins and Downloads/Plugins/token-saving-mods copies; savvy-progress 1.2.1 from johnnyvizz/claude-kit and skins 0.5.16 from hellosverre/claude-skins) so all 17 become discoverable. Updated the seeded/installed /mods switchboard to accept both root plugin.json and .claude-plugin/plugin.json.
- Host fixes (electron/mods/host.ts): map exact ~/.claude/mods in process.run args to ~/.nimbus/mods; map ~/.claude/mods-state and ~/.claude/handoffs to ~/.nimbus counterparts; nativeFolders accepts both manifest layouts; structured tool results (Read file result, Bash stdout/stderr/interrupted, text blocks otherwise) and honor mod-rewritten tool results instead of discarding them (fixes Input Router Read/Bash/connector routing); callModTool uses same text extractor.
- UI fixes: ToolUse mod render props enriched in Chat ToolChip and Code ToolLine; CommandOutput props (command/args/isErrored) passed from Transcript/ErrorCard via MaskedText modProps (fixes skins hook errors).
- Verification: typecheck pass; tests pass incl 6 new ModHost regression tests; isolated harness all 17 mods start and functional checks pass (Input Router routed Read/Bash/connector; screen-share masks all row types; skins panes/markdown/tool rows render; next-steps band; model-router judge; helper-desk/savvy-progress tools; no ~/.claude writes; switchboard lists all); live dev Electron isolated UI showed 17 running mod cards with no errors. Rebuilt/installed app asar sha256 4449c099ed1b88529f306468b95616f8e6dd6162c204a8ee70be7235c618cadf; installed-app CDP smoke (all 17 mods enabled, isolated HOME): 17 cards / 17 running / 0 errors.

## Addendum 9 — agent orchestration and first-turn token measurements (2026-12-21)

A static comparison with Claude Desktop 19.39161.4 informed the audit. Packaged code is evidence of implementation, not evidence of remote-service behavior. Nimbus keeps its own execution, permission and workflow model.

| First “Hello” | Before optimization (9d1bd84) | After prompt work (54720aa) | With agent controls | Reduction vs 9d1bd84 |
| --- | ---: | ---: | ---: | ---: |
| Code | 21,029 | 9,404 | 9,781 | 53.5% |
| Chat | 17,453 | 6,146 | 6,121 | 64.9% |

These are provider-reported input tokens, not the earlier character estimates. Code gained 377 tokens relative to the optimized merge; Chat dropped 25. The new controls are not a further across-the-board token reduction.

Method: run each source tree through AgentHost and the streaming OpenAI-compatible adapter, with a fresh local MLX-LM 0.32.2 server per mode and Qwen2.5-0.5B-Instruct-4bit. Enable optional device, file, artifact, browser and workflow capabilities in an isolated profile, with no external servers, skills, memory or project instructions. Cap generation at eight tokens, suppress tool execution, then repeat the identical body. The final Code / Chat requests exposed 44 / 31 tools. Cold cache reads were zero; exact repeats read 9,780 / 6,120 cached tokens. Nimbus counters matched raw stream usage. This is not a continuing chat, cloud billing estimate or guarantee about other templates.

Review and regression coverage:

- Check Plan mode at dispatch and after permission waits; prevent background workers escaping an isolated workspace or a cancelled workflow.
- Detach cancelled MCP waiters without cancelling a shared poll. Route notifications by ownership, exposing only metadata on explicit subscriptions to unsolicited custom events. An isolated stdio check against @modelcontextprotocol/server-filesystem 2.5.0 enumerated 18 tools and read a fixture before and after reconnect.
- Exercise concurrent runs, queue limits, stale responses, a 64-worker workflow, repair without replaying valid calls, source-qualified skills, and interrupted-session recovery. The real Electron composer harness uses a scripted model, synthetic manual skill and HTTP MCP fixture. It does not use a live user profile.

## Addendum 10 — agent team benchmarks against da21084 (2026-12-21)

Run `npm run bench:agents` in the current checkout. To compare a baseline, set `NIMBUS_BENCH_ROOT` to an extracted source tree with dependencies installed. The runner uses the real agent engine, an isolated checkout and deterministic scripted replies. It measures correctness, turns, tool calls, disk reads, latency and estimated context. Scores give 70 points for a correct result plus up to ten each for tool calls, time and estimated prompt size. Incorrect results score zero. Timing varies with load.

| Four-turn fixture | Prior disk reads | New disk reads | Prior MLX input tokens | New MLX input tokens |
| --- | ---: | ---: | ---: | ---: |
| Read an unchanged ledger three times | 3 | 1 | 67,939 | 52,289 (−23.0%) |
| Change the ledger before the third read | 3 | 2 | 67,939 | 57,487 (−15.4%) |

Both revisions returned 17/17/17 and 17/17/42 respectively, and passed the handoff, offline worker and missing-file fixtures. The numbers above are separate from the runner’s character-based estimates. Each fixture’s four request histories and tool definitions were replayed through a local MLX-LM 0.32.2 server using Qwen2.5-0.5B-Instruct-4bit with one generated token. Totals sum prompt_tokens including cache reads. This measures input size with a fixed sequence of calls, not autonomous model quality, billing or speedups. The other fixtures showed no material estimated token improvement.

The Electron test uses scripted replies to exercise the Team controls, a rejected report, a single correction, dependency release, and graph navigation. Additional tests use actual local Git worktrees for acceptance and conflict handling, and macOS Seatbelt for mandatory local tool isolation. OpenAI incremental requests and Anthropic cache markers are tested using mocked provider streams, not cloud accounts.
