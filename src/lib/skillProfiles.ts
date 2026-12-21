// Skill presets for Settings → Desktop app: one click enables only the skills
// a session type truly needs (descriptions ride in every prompt, so this is
// pure token savings). Manual changes in Plugins → Skills flip the derived
// profile to "Custom" automatically.
export type SkillProfileKey = 'everyday' | 'coding' | 'research' | 'design'

export interface SkillProfileDef { label: string; description: string; skills: string[] }

/** Always enabled in every preset: memory secretary + retrieval/handoff + skill discovery itself. */
export const CORE_SKILLS = ['workspace-memory', 'ai-memory-retrieval', 'ai-memory-handoff', 'using-agent-skills']

export const SKILL_PROFILES: Record<SkillProfileKey, SkillProfileDef> = {
  everyday: {
    label: 'Everyday use',
    description: 'Chat, memory, ideas and connectors — no coding or design tooling loaded.',
    skills: [...CORE_SKILLS, 'find-skills', 'idea-refine', 'interview-me', 'planning-and-task-breakdown', 'context-engineering', 'ai-memory-durable-pages', 'ai-memory-messaging', 'hindsight-docs', 'system-connector', 'mod-authoring', 'magnitude', 'documentation-and-adrs']
  },
  coding: {
    label: 'Coding',
    description: 'Building and fixing software: Swift/macOS, testing, debugging, git, architecture, CodeGraph and REA.',
    skills: [...CORE_SKILLS, 'bama', 'new-mac-app', 'build-and-verify', 'app-brief', 'user-stories', 'spec-driven-development', 'source-driven-development', 'swift-swiftui', 'swift-testing-pro', 'test-mac-app', 'test-driven-development', 'debugging-and-error-recovery', 'code-review-and-quality', 'code-simplification', 'git-workflow-and-versioning', 'incremental-implementation', 'planning-and-task-breakdown', 'improve-architecture', 'improve-loop', 'documentation-and-adrs', 'security-and-hardening', 'performance', 'performance-optimization', 'observability-and-instrumentation', 'ci-cd-and-automation', 'deprecation-and-migration', 'api-and-interface-design', 'understand', 'understand-explain', 'understand-chat', 'understand-diff', 'understand-onboard', 'reverse-engineer-anything', 'craft-anything', 'os-integrations', 'doubt-driven-development', 'shipping-and-launch', 'nimbus-build-install', 'mod-authoring']
  },
  research: {
    label: 'Research',
    description: 'Looking things up and understanding systems: research, memory wiki, codebase understanding, REA.',
    skills: [...CORE_SKILLS, 'research', 'source-driven-development', 'doubt-driven-development', 'craft-anything', 'reverse-engineer-anything', 'clone', 'understand', 'understand-knowledge', 'understand-domain', 'understand-chat', 'understand-explain', 'ai-memory-durable-pages', 'ai-memory-learning-maintenance', 'idea-refine', 'interview-me', 'planning-and-task-breakdown', 'documentation-and-adrs', 'hindsight-docs', 'find-skills', 'context-engineering', 'system-connector']
  },
  design: {
    label: 'Design & UI',
    description: 'App looks and prototypes: macOS design rules, design kits/systems, icons, layout, clone-by-screenshot.',
    skills: [...CORE_SKILLS, 'mac-design', 'design-kit', 'design-system', 'design-from-app', 'app-icon', 'layout-grid', 'ux-design', 'swiftui-design-principles', 'swiftui-pro', 'frontend-ui-engineering', 'clone', 'app-brief', 'user-stories', 'idea-refine', 'build-and-verify', 'new-mac-app', 'bama']
  }
}

export interface SkillLike { id: string; name: string; source: string; enabled: boolean; disabledBy?: string[] }

export interface CustomSkillPreset { name: string; skills: string[] }

export interface AnySkillPreset { key: string; label: string; description: string; skills: string[]; custom?: boolean }

/** Built-in presets plus the user's own (key `user:<index>`). */
export function allSkillPresets(customs: CustomSkillPreset[] = []): AnySkillPreset[] {
  const builtins = (Object.keys(SKILL_PROFILES) as SkillProfileKey[]).map((k) => ({ key: k, ...SKILL_PROFILES[k] }))
  return [...builtins, ...customs.map((c, i) => ({ key: 'user:' + i, label: c.name, description: c.skills.length + ' skills (your preset)', skills: c.skills, custom: true }))]
}

/** Migrate only matched legacy keys. Keep unavailable sources and all other disabled choices. */
export function canonicalDisabled(skills: SkillLike[], disabled: string[]): Set<string> {
  const keys = new Set(disabled)
  const current = new Set(disabled)
  for (const skill of skills) {
    for (const old of skill.disabledBy ?? []) {
      if (!current.has(old)) continue
      keys.delete(old)
      keys.add(skill.id)
    }
  }
  return keys
}

export function disabledForPreset(skills: SkillLike[], previous: string[], keep: string[] | null): string[] {
  const keys = canonicalDisabled(skills, previous)
  for (const skill of skills) {
    if (skill.source !== 'user') continue
    if (!keep || keep.includes(skill.id) || keep.includes(skill.name)) keys.delete(skill.id)
    else keys.add(skill.id)
  }
  return [...keys]
}

/** Disabled-names list for an explicit enabled skill-name set. MCP prompt skills are left alone. */
export function computeDisabledForSet(skills: SkillLike[], enabledNames: string[]): string[] {
  const keep = new Set(enabledNames)
  const out: string[] = []
  for (const s of skills) {
    if (s.source !== 'user') continue
    if (keep.has(s.name) || keep.has(s.id)) continue
    if (!out.includes(s.name)) out.push(s.name)
    if (s.id !== s.name && !out.includes(s.id)) out.push(s.id)
  }
  return out
}

export function computeDisabledSkills(skills: SkillLike[], preset: SkillProfileKey): string[] {
  return computeDisabledForSet(skills, SKILL_PROFILES[preset].skills)
}

/** Which preset key the current enabled set matches exactly, or 'custom'. */
export function detectSkillProfile(skills: SkillLike[], customs: CustomSkillPreset[] = []): string {
  const enabled = new Set(skills.filter((s) => s.source === 'user' && s.enabled).map((s) => s.name))
  if (!enabled.size) return 'custom'
  const presets = allSkillPresets(customs)
  const knownUnion = new Set<string>([...CORE_SKILLS, ...presets.flatMap((p) => p.skills)])
  const enabledKnown = new Set([...enabled].filter((n) => knownUnion.has(n)))
  for (const def of presets) {
    const want = new Set(def.skills.filter((n) => skills.some((s) => s.source === 'user' && (s.name === n || s.id === n))))
    if ([...want].sort().join('|') === [...enabledKnown].sort().join('|')) return def.key
  }
  return 'custom'
}