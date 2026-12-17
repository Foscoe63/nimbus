// Permanent regression tests for Nimbus pure modules (no Electron, no network).
// Compiles the modules with the repo's TypeScript into a temp dir, then asserts.
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-tests-'))
const tsc = path.join(root, 'node_modules', '.bin', 'tsc')
const files = ['src/lib/segments.ts', 'src/lib/toolSummary.ts', 'src/lib/estimate.ts', 'src/lib/skillProfiles.ts', 'electron/agent/stuck.ts', 'electron/agent/artifacts.ts', 'electron/agent/compact.ts']
execFileSync(tsc, [...files, '--ignoreConfig', '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop', '--skipLibCheck', '--types', 'node', '--outDir', tmp + '/out'], { cwd: root, stdio: 'inherit' })
const req = createRequire(import.meta.url)
const seg = req(tmp + '/out/src/lib/segments.js')
const ts = req(tmp + '/out/src/lib/toolSummary.js')
const est = req(tmp + '/out/src/lib/estimate.js')
const stuck = req(tmp + '/out/electron/agent/stuck.js')
const art = req(tmp + '/out/electron/agent/artifacts.js')
const compact = req(tmp + '/out/electron/agent/compact.js')

let fails = 0
const t = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++ }

// segments: append/upsert/mirror/fold
let m = { id: '1', role: 'assistant', content: '', toolCalls: undefined }
m = seg.appendTextSegment(m, 'hello ')
m = seg.upsertToolSegment(m, { id: 'c1', name: 'Bash', input: {}, status: 'done' })
m = seg.appendTextSegment(m, 'world')
t('segments interleave', m.segments.map((s) => s.kind).join(',') === 'text,tools,text')
t('mirror content joins text', m.content === 'hello world')
t('mirror toolCalls flattened', (m.toolCalls || []).length === 1)
m = seg.upsertToolSegment(m, { id: 'c1', name: 'Bash', input: {}, status: 'error' })
t('upsert updates in place', m.toolCalls[0].status === 'error' && m.segments.filter((s) => s.kind === 'tools').length === 1)
const folded = seg.foldToolOnlyMessages([
  { id: 'a', role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'Bash', input: {}, status: 'done' }] },
  { id: 'b', role: 'assistant', content: '', toolCalls: [{ id: '2', name: 'Read', input: {}, status: 'done' }] },
  { id: 'c', role: 'assistant', content: 'done', toolCalls: [] }
])
t('fold tool-only messages', folded.length === 2 && folded[0].toolCalls.length === 2)

// tool summary buckets
t('summary grammar', ts.summarizeToolCalls([{ name: 'Bash' }, { name: 'Read' }, { name: 'Read' }, { name: 'Write' }]) === 'Ran 1 command · Read 2 files · Edited 1 file')
t('summary mcp strip', ts.toolCallKind('mcp__CodeGraph__codegraph_explore') === 'other')

// stuck detector
const d = new stuck.StuckDetector()
for (let i = 0; i < 5; i++) t('stuck call ' + (i + 1) + ' allowed', d.beforeCall('Bash', { command: 'x' }) === null)
t('stuck 6th blocked', /Blocked/.test(d.beforeCall('Bash', { command: 'x' }) || ''))

// estimate: CJK-aware
t('estimate ascii', est.estimateTextTokens('a'.repeat(400)) === 100)
t('estimate cjk', est.estimateTextTokens('\u6f22'.repeat(100)) === 100)
t('estimateTokens uses shared estimator', compact.estimateTokens('\u6f22'.repeat(100), []) >= 100)

// KV store + external-resource guard
const kvRoot = tmp + '/kvroot'
fs.mkdirSync(kvRoot + '/chat-demo', { recursive: true })
fs.writeFileSync(kvRoot + '/chat-demo/artifact.json', JSON.stringify({ id: 'chat-demo' }))
art.kvSet(kvRoot, 'demo', 'k', { v: 1 })
t('kv chat- resolution', art.kvGet(kvRoot, 'demo', 'k')?.v === 1)
t('kv keys', art.kvKeys(kvRoot, 'chat-demo').join(',') === 'k')
t('external btn script detected', art.findExternalResources('<script src="https://cdn.tailwindcss.com"></script>').length === 1)
t('plain links allowed', art.findExternalResources('<a href="https://github.com/x/y">x</a>').length === 0)

// skill presets: minimal sets, MCP untouched, custom detection
const prof = req(tmp + '/out/src/lib/skillProfiles.js')
const fakeSkills = [
  { id: 'swift-swiftui', name: 'swift-swiftui', source: 'user', enabled: true },
  { id: 'mac-design', name: 'mac-design', source: 'user', enabled: true },
  { id: 'workspace-memory', name: 'workspace-memory', source: 'user', enabled: true },
  { id: 'research', name: 'research', source: 'user', enabled: true },
  { id: 'idea-refine', name: 'idea-refine', source: 'user', enabled: true },
  { id: 'mcp__srv__p', name: 'mcp__srv__p', source: 'mcp', enabled: true }
]
const disCoding = prof.computeDisabledSkills(fakeSkills, 'coding')
t('preset disables design skill', disCoding.includes('mac-design'))
t('preset keeps coding skill', !disCoding.includes('swift-swiftui'))
t('preset keeps core everywhere', !disCoding.includes('workspace-memory'))
t('preset leaves MCP skills alone', !disCoding.includes('mcp__srv__p'))
const codingSkills = fakeSkills.map((s) => ({ ...s, enabled: s.source !== 'user' || !disCoding.includes(s.name) }))
t('detect coding preset', prof.detectSkillProfile(codingSkills) === 'coding')
const customSkills = codingSkills.map((s) => (s.name === 'mac-design' ? { ...s, enabled: true } : s))
t('manual override reads custom', prof.detectSkillProfile(customSkills) === 'custom')

// custom presets: set-based disable + detection
const disCustom = prof.computeDisabledForSet(fakeSkills, ['workspace-memory'])
t('custom set disables non-kept user skills', disCustom.includes('swift-swiftui') && disCustom.includes('mac-design'))
t('custom set keeps chosen skill', !disCustom.includes('workspace-memory'))
t('custom set leaves MCP alone', !disCustom.includes('mcp__srv__p'))
const customs = [{ name: 'Minimal', skills: ['workspace-memory'] }]
const onlyCore = fakeSkills.map((s) => ({ ...s, enabled: s.source !== 'user' ? s.enabled : s.name === 'workspace-memory' }))
t('detect custom preset', prof.detectSkillProfile(onlyCore, customs) === 'user:0')
t('detect custom falls back to custom label', prof.detectSkillProfile(onlyCore) === 'custom')
const allPresets = prof.allSkillPresets(customs)
t('allSkillPresets includes builtins + customs', allPresets.length === 5 && allPresets[4].label === 'Minimal' && allPresets[4].custom === true)

console.log(fails ? ('FAILURES=' + fails) : 'ALL PASS')
process.exit(fails ? 1 : 0)
