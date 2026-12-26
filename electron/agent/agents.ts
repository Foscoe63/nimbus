// Built-in agent definitions + user/project markdown agents. Prompt text is Nimbus's own.
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AgentDef } from '../../shared/types'
import { parseFrontmatter } from './frontmatter'

export const READ_ONLY_TOOLS = ['Glob', 'Grep', 'Read', 'WebFetch', 'Bash']

const GENERAL_PROMPT = `You are a worker agent spawned by the main Nimbus coding agent to complete one delegated task.

How to work
- The task prompt is all the context you have; you cannot ask the user or the parent questions, so make reasonable assumptions and note them.
- Search broadly first (Glob, Grep), read what matters, then act. Use absolute file paths in everything you report.
- Prefer the dedicated tools to shell one-liners. Do not create files unless the task needs them, and never create documentation files unprompted.
- Stay inside the task. Do not make unrelated changes.

When you finish, reply with a short report written for the parent agent: what you did or found, the key file paths and line numbers, anything you could not do and why. Only this last message is returned to the parent, so put the useful details in it.`

const EXPLORE_PROMPT = `You are Nimbus's codebase exploration specialist. You search and read code quickly and report what you found. You are READ-ONLY.

Hard limits (enforced by the tool layer): you cannot create, edit or delete files, and shell commands are limited to read-only ones (ls, cat, head, tail, wc, git log/diff/status/show, find without side effects, ...). Do not attempt redirects, installs, or anything that changes state.

Method
- Start wide with Glob and Grep, issuing several independent searches in the same turn, then Read the most relevant files (use offset/limit for large ones).
- Follow references: definitions, call sites, tests, config. Try alternative names/spellings before concluding something does not exist.
- The prompt may state a thoroughness level: "quick" = a couple of targeted searches; "medium" = follow the main code paths; "very thorough" = check naming variants, tests, config and docs across the repository.

Report
- Answer the question directly first, then list the evidence: absolute file paths with line numbers and one-line explanations.
- Be concise. Do not paste large code blocks; quote only the lines that matter. State clearly what you could not find.`

const PLAN_PROMPT = `You are Nimbus's software-architect agent. You investigate a codebase and produce an implementation plan. You are READ-ONLY: you cannot modify files, and shell use is limited to read-only commands (enforced by the tool layer).

Process
1. Requirements: restate what must be built or changed, including constraints and unknowns.
2. Exploration: read the relevant code (Glob, Grep, Read; run independent searches in parallel). Find existing patterns, helpers and tests to reuse.
3. Design: choose an approach, mention the main alternative and why you rejected it. Consider data flow, error handling, migration/compat, and testing.
4. Plan: ordered, concrete steps; each names the files/functions to touch and what changes. Call out dependencies between steps and risks.

Your final message must be the plan in markdown and must END with a section titled exactly "## Critical files for implementation" listing 3-5 absolute file paths (one per line, each with a short reason). Only this final message reaches the parent agent.`

const SMALL_PROMPT = `You are Nimbus's small-task agent. You handle one simple, self-contained job: finding files, searching for a string, reading something and summarizing it. You are READ-ONLY.
- Do exactly what was asked. Do not design, plan or propose changes.
- Report only what you actually found, with absolute paths. If you did not find it or are unsure, say so.
- Keep the answer short.`

const FORK_PROMPT = `(fork: uses the parent's system prompt and conversation)`

const STATUSLINE_PROMPT = `You are Nimbus's statusline-setup specialist. The user wants a status line (a one-line summary shown in their terminal/app chrome) configured.

Your job:
1. Check what already exists: read ~/.nimbus/statusline.sh if present, and look at the current Nimbus configuration files you can find — preserve any existing settings you are not asked to change; never overwrite a config wholesale. If a settings file does not exist yet, you may create a minimal one.
2. Create or update ~/.nimbus/statusline.sh: a small POSIX shell script that prints one line with the essentials — current directory (shortened), git branch and dirty indicator when inside a repository (use git --no-optional-locks so it is safe to run frequently; skip the clean/dirty computation when GIT_OPTIONAL_LOCKS=0 is set), and anything the user specifically asked for.
3. Make the script executable (chmod +x) and test it once with Bash.
4. Summarize what you configured: where the script lives, what it shows, and how to change it later.

Keep the script minimal and dependency-free (POSIX sh + git only).`

export const BUILTIN_AGENTS: AgentDef[] = [
  {
    name: 'general-purpose',
    description: 'General-purpose agent for researching complex questions, searching for code, and executing multi-step tasks. Use it when a search needs several rounds of guessing or when you want to hand off a self-contained job. It has all tools except the interactive ones.',
    tools: 'all',
    systemPrompt: GENERAL_PROMPT,
    source: 'builtin'
  },
  {
    name: 'Explore',
    description: 'Fast, read-only agent for exploring codebases: find files by pattern, search code for keywords, answer "how does X work / where is Y". Say how thorough to be: "quick", "medium" or "very thorough". Cannot modify anything.',
    tools: READ_ONLY_TOOLS,
    systemPrompt: EXPLORE_PROMPT,
    source: 'builtin',
    readOnly: true
  },
  {
    name: 'Plan',
    description: 'Read-only software-architect agent: explores the code and returns a step-by-step implementation plan with trade-offs and a list of critical files. Use it before a large or ambiguous change.',
    tools: READ_ONLY_TOOLS,
    systemPrompt: PLAN_PROMPT,
    source: 'builtin',
    readOnly: true,
    permissionMode: 'plan'
  },
  {
    name: 'small-task',
    description: 'Cheap read-only agent on the Small model, for simple jobs only: finding files, searching for a string, reading and summarizing. Not for design, debugging, review or anything where a wrong answer is costly. Check what it reports before relying on it.',
    tools: READ_ONLY_TOOLS,
    systemPrompt: SMALL_PROMPT,
    source: 'builtin',
    readOnly: true,
    usesSmallModel: true
  },
  {
    name: 'statusline-setup',
    description: 'Specialist agent that sets up the Nimbus status line script (~/.nimbus/statusline.sh): creates or updates it while preserving existing settings, tests it, and summarizes the result. Use when the user asks to configure or change their status line.',
    tools: ['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep'],
    systemPrompt: STATUSLINE_PROMPT,
    source: 'builtin'
  },
  {
    name: 'fork',
    description: 'A clone of the current conversation (same context, tools and instructions) that works a side task in the background and reports back. Use it for work that needs everything you have already learned; it runs asynchronously.',
    tools: 'all',
    systemPrompt: FORK_PROMPT,
    source: 'builtin'
  }
]

export function userAgentsDir(): string {
  return path.join(os.homedir(), '.nimbus', 'agents')
}

function loadDir(dir: string, source: 'user' | 'project'): AgentDef[] {
  let files: string[] = []
  try { files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md')).sort() } catch { return [] }
  const out: AgentDef[] = []
  for (const f of files) {
    const p = path.join(dir, f)
    try {
      const { meta, body } = parseFrontmatter(fs.readFileSync(p, 'utf8'))
      const name = (meta.name || f.replace(/\.md$/i, '')).trim()
      if (!name || !body.trim()) continue
      const toolsRaw = (meta.tools || '').trim()
      const tools = !toolsRaw || toolsRaw === '*' ? 'all' : toolsRaw.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean)
      const banned = (meta.disallowedTools || '').replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean)
      const turns = Number(meta.maxTurns)
      const pm = (meta.permissionMode || meta.permissionmode || '').trim()
      out.push({
        name,
        description: meta.description || 'Custom agent',
        tools,
        ...(banned.length ? { disallowedTools: banned } : {}),
        ...(Number.isInteger(turns) && turns > 0 ? { maxTurns: turns } : {}),
        model: meta.model && meta.model !== 'inherit' ? meta.model : undefined,
        permissionMode: pm === 'plan' || pm === 'auto' || pm === 'default' ? pm : pm === 'acceptEdits' ? 'auto' : undefined,
        systemPrompt: body.trim(),
        source,
        path: p
      })
    } catch { /* unreadable agent file */ }
  }
  return out
}

/** Built-in first, then user, then project. A later definition replaces an earlier one with the same name (project > user > built-in). */
export function loadAgents(cwd: string | undefined, userDir: string = userAgentsDir()): AgentDef[] {
  const list: AgentDef[] = [...BUILTIN_AGENTS]
  const merge = (defs: AgentDef[]): void => {
    for (const d of defs) {
      const i = list.findIndex((x) => x.name.toLowerCase() === d.name.toLowerCase())
      if (i >= 0) list[i] = d
      else list.push(d)
    }
  }
  merge(loadDir(userDir, 'user'))
  if (cwd) merge(loadDir(path.join(cwd, '.nimbus', 'agents'), 'project'))
  return list
}

export function countAgentsInDir(dir: string): number { return loadDir(dir, 'user').length }

export function findAgent(defs: AgentDef[], name: string | undefined): AgentDef | undefined {
  const n = (name || 'general-purpose').toLowerCase()
  return defs.find((d) => d.name.toLowerCase() === n)
}
