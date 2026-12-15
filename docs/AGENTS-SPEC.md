# Nimbus agents spec (parity with the reference engine's built-in agent + subagents)

Source of truth: REA extraction of the reference engine (tool input schemas, SDK typings, built-in agent definitions) — see `docs/reference/agent-tool-schemas.d.ts`
for the exact parameter shapes of the core tools. **Tool names and parameter names must match those schemas** so the model's habits transfer
(`Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep`, … PascalCase, `file_path`, `old_string`, …). Write Nimbus's OWN prompt text — do not paste the reference's prompts.
Everything runs in the main process (`electron/agent/**`), keeps the `electron`-free testable core, and streams through the `AgentEvent` union in `shared/types.ts`.

## 1. The main coding agent
One loop per Code session: assistant turn → tool calls → tool results → next turn, until the model stops, aborts, errors or hits `maxSteps`.
- System prompt (built per run, own wording): role; working directory + git branch + platform + date; tool-use guidance (prefer dedicated tools over shell, read before edit, parallel independent calls, be concise);
  user instructions (`yourNimbus.instructions`) + memory items; output style (`code.outputStyle`); behaviours from `code.*` (summary & next steps, unrelated-task policy, dynamic workflows, PR description);
  available skills (name + description) and available agents (name + whenToUse) listed in the `Skill` / `Agent` tool descriptions; enabled MCP tool names.
- Permission modes: `manual` (ask for edits/shell/network/MCP), `auto` (act inside cwd + trusted folders, pause for risky), `bypass` (config.code.bypassPermissions), and **plan mode** (read-only tools only).
- Tools (gated by `AgentRunRequest.tools` and by the agent's own allowlist). Parameter shapes: `docs/reference/agent-tool-schemas.d.ts`.
  - **Read** `{file_path, offset?, limit?}` → numbered lines (`cat -n` style), default 2000 lines, long lines truncated; images → returned as an attachment note; refuse binaries; `allow_large?`.
  - **Write** `{file_path, content}` — must have Read the file first if it exists (track read-set per run; error otherwise), creates parent dirs.
  - **Edit** `{file_path, old_string, new_string, replace_all?}` — exact match, fail if not found or not unique (unless replace_all); show a diff in the tool result; must have Read first.
  - **NotebookEdit** `{notebook_path, cell_id?, new_source, cell_type?, edit_mode?}` — edit `.ipynb` JSON cells (replace/insert/delete).
  - **Glob** `{pattern, path?}` → paths sorted by mtime desc, capped. **Grep** `{pattern, path?, glob?, output_mode (content|files_with_matches|count), -B,-A,-C,context,-n,-i,-o,type,head_limit,offset,multiline}` via `rg` if present else `grep`.
  - **Bash** `{command, timeout?(ms,max 600000,default 120000), description?, run_in_background?}` in a persistent-per-run shell cwd; output merged and capped (~30k chars); `run_in_background` returns a task id immediately; completion is reported to the model on a later turn.
  - **BashOutput-equivalent**: `TaskGet{taskId}` returns status + latest output for a background shell or agent task; **TaskStop** `{task_id|shell_id}` kills it.
  - **WebFetch** `{url, prompt}` — fetch + readable-text extraction, then answer `prompt` over the page with a cheap sub-call to the same provider/model (cap ~100k chars; honor `capabilities.allowedSites`); **WebSearch** `{query, allowed_domains?, blocked_domains?}` — best-effort keyless search (e.g. DuckDuckGo HTML endpoint, parsed) returning title/url/snippet; clear error if unreachable.
  - **TodoWrite** `{todos[{content,status,activeForm}]}` → emits `{type:'todos'}` (UI shows a live checklist). **TaskCreate/TaskUpdate/TaskGet/TaskList**: a richer task list with `blocks/blockedBy/owner/status` → emits `{type:'tasks'}`.
  - **AskUserQuestion** `{questions[{question,header,options[{label,description}],multiSelect}]}` → emits `{type:'question'}` and BLOCKS until `respondQuestion` (answers map) or dismissal ("User dismissed the question").
  - **EnterPlanMode** / **ExitPlanMode** `{allowedPrompts?}`: see §3.
  - **Skill** `{skill, args?}` → loads that skill's `SKILL.md` body (+ lists bundled resource files); **ListSkills**.
  - **EnterWorktree** `{name?,path?}` / **ExitWorktree** `{action:keep|remove, discard_changes?}` — switch the run's cwd into/out of a git worktree (uses the same worktree helper as `gitCreateWorktree`; refuse removal with uncommitted changes unless `discard_changes`).
  - **Monitor** `{description, timeout_ms, command?}` — run a long command in the background and stream its lines to the model as notifications until it exits/times out.
  - **ScheduleWakeup** `{delaySeconds?, reason?, prompt?, stop?}` and **CronCreate/CronDelete/CronList** `{cron, prompt, recurring?, durable?}` — in-app scheduler (main-process timers while the app is running; `durable` persists to disk and re-arms at launch). Firing injects `prompt` into the session as a user message (notification if backgrounded).
  - **memory_list / memory_read / memory_write** — read/append the Nimbus memory items (`config.yourNimbus.memory.items`) when `code.autoMemory` and `memory.useMemory`; broadcast `config:updated`.
  - **MCP tools** `mcp__<server>__<tool>` and **ListMcpResources / ReadMcpResource** (resources/list, resources/read) when a server supports them.
  - **SendMessage** `{to, message, summary?}` and **Agent** — see §2. **ToolSearch** `{query,max_results}` — when more than ~40 tools are available, defer MCP tool schemas and let the model fetch them by query.
- Streaming, abort, `maxSteps`, usage events, permission asks: as in the Lane D brief. Tool results are fed back in the provider-native shape (OpenAI `tool` role / Anthropic `tool_result`).
- Parallel tool calls in one assistant turn run concurrently when independent (reads/searches/Agent calls); writes run serially.
- Context management: track estimated tokens; at ≥ ~80% of the model's context window (use the provider-reported window when available, else `contextWindow` default 128k) auto-compact: summarize older turns into one system-visible summary message, keep the latest N turns + tool results needed; emit `{type:'notice'}`. A `compact` request (slash `/compact`) triggers it on demand.

## 2. Subagents (the `Agent` tool)
`Agent {description(3–5 words), prompt, subagent_type?, model?, effort?, run_in_background?, name?, mode?, isolation?}`.
- Spawns a **fresh child loop** with its own empty context, its own system prompt (from the AgentDef), a restricted tool set, and the given prompt as its only user message. Child gets NO `Agent` tool (no nesting) except `fork`.
- Only the child's **final message** is returned to the parent as the tool result (plus a short footer: tool count, duration). The child's full stream is forwarded to the UI wrapped as `subagent_start` → `subagent_event*` → `subagent_done`, so the transcript can show a collapsible card. Usage rolls up into the run total.
- Several `Agent` calls in one assistant turn run **concurrently** (always for read-only types; for others when `parallelAgents`). Concurrency cap 4; extra calls queue.
- `run_in_background: true` → returns `{task id}` immediately; on completion a `notice` event fires and the result is injected into the parent on its next turn (and, if the parent already finished, appended as a new user-side system note + desktop notification). `TaskGet` can poll it; `TaskStop` / `stopTask` cancels it.
- `name` makes the agent addressable: **SendMessage** `{to:name, message}` delivers a message to a running agent (queued for its next step) or resumes a finished one with that message appended to its transcript.
- `model`: alias (`sonnet|opus|haiku|fable`) or exact id; Nimbus resolves it against the session's provider model list (case-insensitive substring match, e.g. "haiku"), else inherits the parent's model. `effort` as for the parent.
- `mode`: the child's permission mode (`default`=inherit, `plan`, `auto`, `acceptEdits` = allow edits without asking, `bypassPermissions` only if the parent run has it). `isolation:"worktree"`: run the child in a fresh git worktree (cleaned up automatically if it made no changes, otherwise path+branch are returned). `remote` → error "not supported".
- Permission prompts raised by a child surface in the parent's UI (the `permission` event carries the child's `runId`/tool and a `subagentId` in the summary) — the user approves them like any other.
- **Built-in types** (`electron/agent/agents.ts`, `AgentDef.source='builtin'`):
  1. `general-purpose` — "researching complex questions, searching code, executing multi-step tasks"; all tools except Agent/AskUserQuestion/plan-mode tools.
  2. `Explore` — fast, **strictly read-only** codebase search specialist; tools: Glob, Grep, Read, WebFetch, and Bash restricted to read-only commands (reject writes/redirects/mutating git); prefers parallel searches; reports findings concisely; accepts a thoroughness hint in the prompt (quick / medium / very thorough). Default model: parent's (user may override by naming a model).
  3. `Plan` — **strictly read-only** software-architect: explores, designs an implementation plan (requirements → exploration → design → step-by-step plan, dependencies, risks) and MUST end with a section "Critical files for implementation" listing 3–5 paths.
  4. `fork` — a clone of the parent's current conversation (same system prompt, tools and full message history) that works a side task in the background and reports back; the only type that may itself call Agent.
  5. User/project agents: markdown files `~/.nimbus/agents/*.md` and `<cwd>/.nimbus/agents/*.md` with frontmatter `name`, `description`, `tools` (comma list or omitted=all), `model`, `permissionMode`; the body is the system prompt. Project overrides user overrides built-in by name. `agentsList(cwd)` returns all (builtin first). Descriptions are listed in the Agent tool's description so the model knows when to delegate.
- When the parent should delegate (describe in the Agent tool description, own wording): open-ended searches needing several rounds; broad codebase questions; independent subtasks that can run in parallel; keeping bulky output out of the main context. When NOT to: a single known file/symbol lookup, tiny edits.
- Subagent budget: `maxSteps` = min(parent's, 25) unless the AgentDef says otherwise; timeouts propagate abort.

## 3. Plan mode
- Entered by `EnterPlanMode` (model-initiated; asks the user via a `plan`-less permission prompt, kind `plan`), by the user (`planMode:true`, slash `/plan`, `setPlanMode`), or by an agent with `permissionMode:'plan'`.
- In plan mode only read-only tools are offered (Read, Glob, Grep, WebFetch, WebSearch, Skill, read-only Bash, Agent(Explore/Plan), TodoWrite, AskUserQuestion, memory read). Any attempted write is rejected with a message telling the model to finish planning.
- The model ends with `ExitPlanMode` carrying its plan (the last assistant text/plan markdown) → `{type:'plan'}` event and the loop BLOCKS until `respondPlan`: `approve` → leave plan mode, continue in the session's permission mode; `approve-auto` → continue in auto; `reject` (+feedback) → stay in plan mode and the feedback is returned as the tool result. Emit `{type:'mode',planMode}` on every change.

## 4. Slash commands (renderer; Lane C) — all functional
`/model` (open picker) · `/effort` · `/plan` (toggle plan mode) · `/compact` · `/clear` (new empty context, same session settings) · `/rewind` (truncate to an earlier user message, restoring nothing on disk but clearly noted) · `/fork` (duplicate the session at this point) ·
`/subtask <prompt>` (run a background `fork`) · `/btw <question>` (side question answered with a one-off non-agent call over a copy of the transcript; shown in a transient popover and NOT added to the session) · `/mcp` and `/plugin` (open Settings > Plugins) ·
`/focus` (toggle Focus transcript view) · `/fast` (toggle low effort) · `/feedback` (open feedback URL) · `/ultrareview` (sends a canned instruction that makes the main agent launch 3–4 parallel review subagents over the working-tree diff — correctness, security, tests, style — then synthesize one prioritized review).
Plus user skills as `/skill-name`.

## 5. UI contract for subagents/tasks (Lane C)
- A tool_call whose name is `Agent` renders as an **agent card**: icon, `description`, agent type chip, model, live status (spinner → ✓/✗), tool count, duration, token usage, `background` badge; expandable to show the child's nested transcript (its text + tool lines, same renderer as the parent) built from `subagent_event`s; `Stop` button (→ `stopTask`).
- `todos`/`tasks` events render a pinned checklist above the composer (collapsible) and in the Details panel. `question` events render an options card (radio/checkbox, "Other…" text) → `respondQuestion`. `plan` events render a plan card with Approve / Approve & auto / Keep planning (+ feedback box) → `respondPlan`. `mode` toggles a "Plan mode" chip in the composer. `notice` renders as a muted inline line.
- Transcript view levels (`code.defaultTranscriptView`): Normal = prose + one-line tool lines + agent cards collapsed; Focus = prose only + final summaries; Thinking = adds thinking blocks; Verbose = everything expanded.
- Settings > Plugins gets an **Agents** filter listing builtin/user/project agent definitions (name, description, source badge, tools) with "Open agents folder".