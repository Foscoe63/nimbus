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
const files = ['src/lib/segments.ts', 'src/lib/toolSummary.ts', 'src/lib/estimate.ts', 'src/lib/skillProfiles.ts', 'electron/agent/stuck.ts', 'electron/agent/artifacts.ts', 'electron/agent/compact.ts', 'electron/agent/trace.ts', 'electron/mods/archive.ts', 'shared/shortcuts.ts', 'shared/modContract.ts', 'src/lib/diffComments.ts', 'electron/agent/retry.ts', 'electron/agent/checkpoints.ts', 'src/lib/i18n/index.ts', 'src/lib/i18n/catalogs.ts', 'electron/services/i18n.ts', 'src/lib/mcpPresets.ts', 'shared/artifactStudio.ts', 'electron/agent/pptxModel.ts', 'electron/agent/sandbox.ts', 'electron/services/artifactApp.ts', 'src/components/code/util.ts', 'src/lib/slash.ts', 'src/components/code/slash.ts', 'src/components/chat/slash.ts', 'shared/windowLayout.ts', 'shared/watchTimeline.ts', 'shared/deviceUi.ts', 'electron/services/convFiles.ts', 'shared/artifactBridgeShim.ts', 'electron/services/mlxModels.ts', 'electron/mods/host.ts']
execFileSync(tsc, [...files, '--ignoreConfig', '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop', '--skipLibCheck', '--types', 'node', '--outDir', tmp + '/out'], { cwd: root, stdio: 'inherit' })
try { fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'), 'dir') } catch { /* link already exists */ }
const req = createRequire(import.meta.url)
const seg = req(tmp + '/out/src/lib/segments.js')
const ts = req(tmp + '/out/src/lib/toolSummary.js')
const est = req(tmp + '/out/src/lib/estimate.js')
const stuck = req(tmp + '/out/electron/agent/stuck.js')
const art = req(tmp + '/out/electron/agent/artifacts.js')
const compact = req(tmp + '/out/electron/agent/compact.js')
const trace = req(tmp + '/out/electron/agent/trace.js')
const arc = req(tmp + '/out/electron/mods/archive.js')
const sc = req(tmp + '/out/shared/shortcuts.js')
const mc = req(tmp + '/out/shared/modContract.js')
const dc = req(tmp + '/out/src/lib/diffComments.js')
const rt = req(tmp + '/out/electron/agent/retry.js')
const cp = req(tmp + '/out/electron/agent/checkpoints.js')
const i18n = req(tmp + '/out/src/lib/i18n/index.js')
const studio = req(tmp + '/out/shared/artifactStudio.js')
const pptxModel = req(tmp + '/out/electron/agent/pptxModel.js')
const sandbox = req(tmp + '/out/electron/agent/sandbox.js')
const artifactApp = req(tmp + '/out/electron/services/artifactApp.js')
const utilMod = req(tmp + '/out/src/components/code/util.js')
const slashLib = req(tmp + '/out/src/lib/slash.js')
const codeSlash = req(tmp + '/out/src/components/code/slash.js')
const chatSlash = req(tmp + '/out/src/components/chat/slash.js')
const mi18n = req(tmp + '/out/electron/services/i18n.js')
const presets = req(tmp + '/out/src/lib/mcpPresets.js')
const wl = req(tmp + '/out/shared/windowLayout.js')
const wt = req(tmp + '/out/shared/watchTimeline.js')
const du = req(tmp + '/out/shared/deviceUi.js')
const cf = req(tmp + '/out/electron/services/convFiles.js')
const shim = req(tmp + '/out/shared/artifactBridgeShim.js')
const mlxModels = req(tmp + '/out/electron/services/mlxModels.js')
const modsHost = req(tmp + '/out/electron/mods/host.js')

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

// diff review comments
const fc = dc.formatComments([
  { path: 'a.ts', line: 9, side: 'new', code: 'const b = 2', text: 'rename this' },
  { path: 'a.ts', line: 3, side: 'old', code: 'old()', text: 'why removed?' }
])
t('comments grouped + sorted by line', fc.indexOf('a.ts:3') < fc.indexOf('a.ts:9') && /### a\.ts/.test(fc))
t('removed-line marker', /a\.ts:3 \(removed line\)/.test(fc))
t('no comments -> empty prompt', dc.formatComments([]) === '')

// trace export
const trDir = tmp + '/traces'
const seen = []
const emit = trace.withTrace((e) => seen.push(e), 'run/../x', trDir)
emit({ type: 'text', content: 'x'.repeat(5000) })
emit({ type: 'attach', data: 'data:image/png;base64,AAAA' })
const lines = fs.readFileSync(trDir + '/run_.._x.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l))
t('trace passes events through', seen.length === 2)
t('trace writes one line per event with seq', lines.length === 2 && lines[1].seq === 1)
t('trace truncates long strings', lines[0].event.content.length < 2100 && /chars\]/.test(lines[0].event.content))
t('trace never writes data URLs', /\[data-url/.test(lines[1].event.data))
const noop = (e) => e
t('trace is off by default', trace.withTrace(noop, 'r', null) === noop && trace.traceDir({}) === null)
t('trace env switch', trace.traceDir({ NIMBUS_TRACE_DIR: '/x' }) === '/x')

// archive safety
t('unsafe: absolute', arc.unsafeEntry('/etc/passwd'))
t('unsafe: dotdot', arc.unsafeEntry('a/../../b'))
t('unsafe: backslash', arc.unsafeEntry('a\\b'))
t('unsafe: drive', arc.unsafeEntry('C:/x'))
t('safe: normal', !arc.unsafeEntry('mod/hooks/register.tsx'))
t('symlink line detected', arc.isSymlinkLine('lrwxr-xr-x  3.0 unx  4 bx stor 26-Dec-01 00:00 a'))
t('regular file line ok', !arc.isSymlinkLine('-rw-r--r--  3.0 unx  4 bx stor 26-Dec-01 00:00 a'))
t('summary parse', JSON.stringify(arc.parseSummary('3 files, 1234 bytes uncompressed, 99 bytes compressed:  92.0%')) === '{"files":3,"bytes":1234}')

// shortcut table must not bind two actions to one accelerator
const sp = sc.validateShortcuts()
t('shortcut table has no conflicts' + (sp.length ? ' (' + sp.join('; ') + ')' : ''), sp.length === 0)
t('validator detects conflicts', sc.validateShortcuts([{ id: 'a', label: '', group: 'General', accelerator: 'X' }, { id: 'b', label: '', group: 'General', accelerator: 'x' }]).length === 1)

// mod contract: additive-only, and documented
const modsDoc = fs.readFileSync(path.join(root, 'docs/MODS.md'), 'utf8')
t('contract version', /^\d+\.\d+$/.test(mc.MOD_API_VERSION))
for (const ev of mc.MOD_EVENTS) t('MODS.md documents event ' + ev, modsDoc.includes(ev))
for (const ns of mc.MOD_NAMESPACES) t('MODS.md documents $.' + ns, modsDoc.includes('$.' + ns))
const REQUIRED_1_0 = ['session.start', 'prompt.submit', 'tool.call', 'turn.complete', 'ui.render']
t('contract keeps 1.0 events', REQUIRED_1_0.every((e) => mc.MOD_EVENTS.includes(e)))

// retry policy
t('retry-after seconds', rt.parseRetryAfter('120') === 120000)
t('retry-after http date', Math.abs(rt.parseRetryAfter('Wed, 21 Oct 2026 07:28:30 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT')) - 30000) < 1)
t('retry-after capped at 15 min', rt.parseRetryAfter('999999') === 15 * 60000)
t('retry-after garbage', rt.parseRetryAfter('soon') === undefined && rt.parseRetryAfter(null) === undefined)
const withCause = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) })
t('classify 429', rt.classifyFailure(new Error('HTTP 429 — slow down')).kind === 'rate')
t('classify 503', rt.classifyFailure(new Error('HTTP 503')).kind === 'server')
t('classify 401 is final', rt.classifyFailure(new Error('HTTP 401 — bad key')).kind === 'other')
t('classify dns failure via cause', rt.classifyFailure(withCause('ENOTFOUND')).kind === 'unreachable')
t('classify cert failure via cause', rt.classifyFailure(withCause('DEPTH_ZERO_SELF_SIGNED_CERT')).kind === 'cert')
t('classify reset', rt.classifyFailure(new Error('read ECONNRESET')).kind === 'network')
{
  const st = rt.newRetryState(); let n = 0
  while (rt.nextDelay(st, new Error('HTTP 503'), 0, () => 0.5) !== null) n++
  t('gives up after 10 retries', n === 10)
  const gaps = []; const st2 = rt.newRetryState()
  for (let i = 0; i < 6; i++) gaps.push(rt.nextDelay(st2, new Error('HTTP 500'), 0, () => 0.5))
  t('backoff 2,4,8,10,10,10s', gaps.join(',') === '2000,4000,8000,10000,10000,10000')
  t('honors retry-after', rt.nextDelay(rt.newRetryState(), Object.assign(new Error('HTTP 429'), { retryAfterMs: 60000 }), 0, () => 0.5) === 60000)
  const su = rt.newRetryState()
  t('unreachable keeps going past 10 tries', Array.from({ length: 15 }, (_, i) => rt.nextDelay(su, withCause('ENETUNREACH'), i * 1000, () => 0.5)).every((x) => x !== null && x <= 30000))
  t('unreachable gives up after an hour', rt.nextDelay(su, withCause('ENETUNREACH'), 61 * 60000, () => 0.5) === null)
  t('cert never retried', rt.nextDelay(rt.newRetryState(), withCause('CERT_HAS_EXPIRED'), 0) === null)
}
{
  const ac = new AbortController(); let calls = 0; const notes = []; const sleeps = []; let beats = 0
  const fakeSleep = async (ms) => { sleeps.push(ms) }
  const ok = await rt.withRetries(async () => { if (++calls < 3) throw new Error('HTTP 502'); return 'ok' }, ac.signal, (m) => notes.push(m), { sleep: fakeSleep, random: () => 0.5 })
  t('withRetries recovers', ok === 'ok' && calls === 3 && notes.length === 2 && /retry 1\/10/.test(notes[0]))
  calls = 0
  let threw = false
  try { await rt.withRetries(async (mark) => { calls++; mark(); throw new Error('HTTP 502') }, ac.signal, undefined, { sleep: fakeSleep }) } catch { threw = true }
  t('no retry after output was emitted', threw && calls === 1)
  calls = 0; threw = false
  try { await rt.withRetries(async () => { calls++; throw new Error('HTTP 401') }, ac.signal, undefined, { sleep: fakeSleep }) } catch { threw = true }
  t('no retry on 401', threw && calls === 1)
  calls = 0; sleeps.length = 0
  await rt.withRetries(async () => { if (++calls < 2) throw Object.assign(new Error('HTTP 429'), { retryAfterMs: 100000 }); return 1 }, ac.signal, undefined, { sleep: fakeSleep, heartbeat: () => beats++, random: () => 0.5 })
  t('long waits sleep in 30s slices with heartbeats', sleeps.join(',') === '30000,30000,30000,10000' && beats === 3)
  const ac2 = new AbortController(); ac2.abort(new Error('stopped'))
  let stopped = false
  try { await rt.withRetries(async () => { throw new Error('HTTP 503') }, ac2.signal, undefined, { sleep: fakeSleep }) } catch (e) { stopped = true }
  t('aborted run is not retried', stopped)
  const ac3 = new AbortController(); setTimeout(() => ac3.abort(new Error('stop')), 20)
  let cancelled = false
  try { await rt.abortableSleep(5000, ac3.signal) } catch { cancelled = true }
  t('sleep is cancellable', cancelled)
}

// file checkpoints (rewind)
{
  const root = tmp + '/ck', proj = tmp + '/proj'
  fs.mkdirSync(proj, { recursive: true })
  const a = proj + '/a.txt', b = proj + '/sub/b.txt'
  fs.writeFileSync(a, 'one')
  cp.recordPreImage(root, 'c1', 't1', a); fs.writeFileSync(a, 'two')
  cp.recordPreImage(root, 'c1', 't1', a); fs.writeFileSync(a, 'two-again') // second record in same turn is ignored
  fs.mkdirSync(proj + '/sub'); cp.recordPreImage(root, 'c1', 't1', b); fs.writeFileSync(b, 'new file')
  cp.recordPreImage(root, 'c1', 't2', a); fs.writeFileSync(a, 'three')
  t('pending lists files that differ', cp.pendingRestores(root, 'c1', ['t2']).join() === a)
  t('pending from t1 covers both files', cp.pendingRestores(root, 'c1', ['t1', 't2']).length === 2)
  const r2 = cp.restoreFiles(root, 'c1', ['t2'])
  t('restore last turn only', fs.readFileSync(a, 'utf8') === 'two-again' && r2.restored.length === 1 && fs.existsSync(b))
  const r1 = cp.restoreFiles(root, 'c1', ['t1', 't2'])
  t('restore earliest pre-image, remove agent-created file', fs.readFileSync(a, 'utf8') === 'one' && !fs.existsSync(b) && r1.deleted.length === 1)
  t('turns are dropped after restore', cp.pendingRestores(root, 'c1', ['t1', 't2']).length === 0)
  t('record never throws on bad path', (() => { try { cp.recordPreImage(root, 'c1', 't3', '/nonexistent/\0/x'); return true } catch { return false } })())
  fs.mkdirSync(root + '/gone/t1', { recursive: true }); fs.mkdirSync(root + '/recent/t1', { recursive: true }); fs.mkdirSync(root + '/alive/t1', { recursive: true })
  const old = (Date.now() - 20 * 86400000) / 1000
  fs.utimesSync(root + '/gone', old, old); fs.utimesSync(root + '/alive', old, old)
  t('prune removes old orphans only', cp.pruneOrphans(root, ['alive', 'c1'], 14 * 86400000).join() === 'gone' && fs.existsSync(root + '/recent') && fs.existsSync(root + '/alive'))
  t('prune does nothing when the conversation list is empty', cp.pruneOrphans(root, [], 0).length === 0)
  cp.dropConversation(root, 'c1')
  t('dropConversation removes data', !fs.existsSync(root + '/c1'))
}


// ---- i18n (Lane B) ----
{
  t('i18n resolve explicit wins', i18n.resolveLocale('de', 'en-US') === 'de')
  t('i18n resolve system region', i18n.resolveLocale('', 'es-419') === 'es' && i18n.resolveLocale('', 'zh-Hans') === 'zh' && i18n.resolveLocale('', 'fr-FR') === 'fr')
  t('i18n new locales resolve', i18n.resolveLocale('', 'pt-BR') === 'pt' && i18n.resolveLocale('', 'it-IT') === 'it' && i18n.resolveLocale('', 'ko-KR') === 'ko' && i18n.resolveLocale('', 'ru-RU') === 'ru')
  t('i18n expanded catalog', Object.keys(i18n.catalogs.en).length >= 1000 && i18n.makeT('it')('sidebar.newChat') !== 'New chat' && i18n.makeT('ja')('sidebar.newChat') !== 'New chat')
  t('i18n resolve unknown falls back en', i18n.resolveLocale('', 'xx-YY') === 'en' && i18n.resolveLocale('zz', 'en-US') === 'en')
  const td = i18n.makeT('de')
  t('i18n translates', td('sidebar.newChat') !== 'New chat' && td('sidebar.newChat') === i18n.catalogs.de['sidebar.newChat'])
  t('i18n interpolation', i18n.makeT('en')('sidebar.usageTokens', { tokens: 42 }) === '42 tokens · 7d')
  t('i18n fallback missing key', i18n.makeT('de')('no.such.key') === 'no.such.key')
  const enKeys = Object.keys(i18n.catalogs.en).sort()
  for (const loc of i18n.SUPPORTED_LOCALES) {
    const k = Object.keys(i18n.catalogs[loc]).sort()
    t('i18n catalog parity ' + loc, JSON.stringify(k) === JSON.stringify(enKeys))
  }
  t('i18n menu locale', mi18n.resolveMenuLocale('', 'de-DE') === 'de' && mi18n.resolveMenuLocale('ja', 'en-US') === 'ja' && mi18n.makeMenuT('de')('menu.file') === 'Datei')
  const mEn = Object.keys(mi18n.menuCatalogs.en).sort()
  for (const loc of mi18n.SUPPORTED_LOCALES) t('menu catalog parity ' + loc, JSON.stringify(Object.keys(mi18n.menuCatalogs[loc]).sort()) === JSON.stringify(mEn))
  t('menu keys mirrored in renderer catalog', mEn.every((k) => k in i18n.catalogs.en))
  t('mcp presets shape', presets.MCP_PRESETS.length >= 3 && presets.MCP_PRESETS.every((p) => p.id && p.name && p.blurb && p.config && p.config.enabled === false))
  const p1 = presets.presetToConfig(presets.MCP_PRESETS[0]); const p2 = presets.presetToConfig(presets.MCP_PRESETS[0])
  t('mcp preset fresh ids + deep copy', p1.id !== p2.id && p1 !== p2 && p1.headers !== p2.headers)
}


// ---- artifact studio (slides/design models, comments), pptx export, artifact-app installer ----
{
  const sd = studio.defaultSlidesDoc('Deck')
  t('studio slides default has 4 slides', sd.slides.length === 4 && sd.slides[0].layout === 'title')
  const html = studio.renderSlidesHtml(sd, 'Deck')
  t('studio slides html self-contained', html.startsWith('<!doctype html>') && html.includes('class="slide') && !/src="http/i.test(html))
  const parsed = studio.parseSlidesHtml(html)
  t('studio slides parse roundtrip', parsed && parsed.slides.length === 4 && parsed.slides[0].title === (sd.slides[0].title || 'Deck') && parsed.slides[1].bullets.length === 3 && parsed.slides[1].layout === 'bullets')
  const norm = studio.normalizeSlidesDoc({ theme: { bg: '#000000' }, slides: [{ layout: 'bullets', title: 'T', bullets: ['a', 2, ''] }] }, 'X')
  t('studio slides normalize bad values', norm.slides.length === 1 && norm.slides[0].bullets.join() === 'a' && norm.theme.accent === studio.DEFAULT_SLIDES_THEME.accent)
  t('studio slides normalize null -> default', studio.normalizeSlidesDoc(null, 'Fallback').slides.length === 4)

  const dd = studio.defaultDesignDoc()
  t('studio design default has 2 boards', dd.artboards.length === 2 && dd.artboards[0].width === 560)
  const dhtml = studio.renderDesignHtml(dd, 'Design')
  t('studio design html has boards', dhtml.includes('class="board"') && dhtml.includes('data-board=') && dhtml.includes(dd.artboards[0].elements[1].text))
  const dparsed = studio.parseDesignHtml(dhtml)
  t('studio design parse boards/sizes', dparsed && dparsed.artboards.length === 2 && dparsed.artboards[0].width === 560 && dparsed.artboards[1].width === 300 && dparsed.artboards[0].elements.some((e) => e.text === 'Headline goes here'))
  t('studio design normalize null -> default', studio.normalizeDesignDoc({}).artboards.length === 2)

  const cm = studio.normalizeComments([{ body: 'Fix spacing', anchor: { text: 'Headline', selector: 'h1', slide: 0 }, resolved: true }, { body: '' }, 'bad'])
  t('studio comments normalize', cm.length === 1 && cm[0].body === 'Fix spacing' && cm[0].anchor.selector === 'h1' && cm[0].resolved === true)

  // pptx
  const buf = await pptxModel.buildPptxBuffer(sd, 'Deck')
  t('pptx buffer is a zip', Buffer.isBuffer(buf) && buf.length > 5000 && buf[0] === 0x50 && buf[1] === 0x4b)
  const pptxFile = path.join(tmp, 'deck.pptx')
  fs.writeFileSync(pptxFile, buf)
  const entries = execFileSync('unzip', ['-Z1', pptxFile], { encoding: 'utf8' })
  t('pptx contains 4 slides', entries.includes('ppt/slides/slide1.xml') && entries.includes('ppt/slides/slide4.xml') && entries.includes('ppt/presentation.xml'))
  const s1 = execFileSync('unzip', ['-p', pptxFile, 'ppt/slides/slide1.xml'], { encoding: 'utf8' })
  t('pptx slide1 has deck title', s1.includes('Your title here') || s1.includes('Deck'))

  // artifact app bundle
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-apps-'))
  const entry = path.join(fakeHome, 'index.html')
  fs.writeFileSync(entry, '<!doctype html><title>App</title><h1>Hello</h1>')
  const rec = artifactApp.installArtifactApp({ id: 'test-app', title: 'My Test App', entry }, fakeHome)
  t('artifact app installs', fs.existsSync(rec.appPath) && fs.existsSync(path.join(rec.appPath, 'Contents', 'MacOS', 'launcher')))
  const infoP = fs.readFileSync(path.join(rec.appPath, 'Contents', 'Info.plist'), 'utf8')
  t('artifact app plist identity', infoP.includes('app.nimbus.artifact.test-app') && infoP.includes('NimbusArtifactId'))
  const launcher = fs.readFileSync(path.join(rec.appPath, 'Contents', 'MacOS', 'launcher'), 'utf8')
  t('artifact app launcher deep link', launcher.includes('nimbus://artifact?id=test-app') && fs.statSync(path.join(rec.appPath, 'Contents', 'MacOS', 'launcher')).mode & 0o111)
  t('artifact app copy of html', fs.existsSync(path.join(rec.appPath, 'Contents', 'Resources', 'artifact.html')))
  t('artifact app listed', artifactApp.listArtifactApps(fakeHome).length === 1)
  const rec2 = artifactApp.installArtifactApp({ id: 'other-app', title: 'My Test App', entry }, fakeHome)
  t('artifact app title collision keeps both', rec2.appPath !== rec.appPath && artifactApp.listArtifactApps(fakeHome).length === 2)
  t('artifact app uninstall', artifactApp.uninstallArtifactApp('test-app', fakeHome) === true && !fs.existsSync(rec.appPath) && artifactApp.listArtifactApps(fakeHome).length === 1)
}


// ---- code /clear display ----
{
  const msgs = [{ role: 'user', content: 'a', id: 'u1' }, { role: 'assistant', content: 'b', id: 'a1' }, { role: 'system', content: 'Context cleared', id: 'clear:1' }, { role: 'user', content: 'c', id: 'u2' }]
  const vis = utilMod.afterLastClear(msgs)
  t('afterLastClear keeps clear divider and later messages', vis.length === 2 && vis[0].id === 'clear:1' && vis[1].id === 'u2')
  t('afterLastClear returns all without clear marker', utilMod.afterLastClear(msgs.slice(0, 2)).length === 2)
  t('afterLastClear uses last clear marker', utilMod.afterLastClear([...msgs, { role: 'system', id: 'clear:2', content: 'Context cleared' }]).length === 1)
}


// ---- slash command engine (shared by Chat + Code) ----
{
  t('slash parser rejects plain text', slashLib.parseSlashInput('hello /clear') === null && slashLib.parseSlashInput('/') === null)
  const parsed = slashLib.parseSlashInput('  /Effort HIGH  ')
  t('slash parser normalizes name and trims args', parsed && parsed.name === 'effort' && parsed.args === 'HIGH')
  t('slash query only while typing a name', slashLib.slashQuery('/eff') === 'eff' && slashLib.slashQuery('/effort ') === undefined)
  const cmds = [{ name: 'model', description: 'Choose model' }, { name: 'compact', description: 'Summarize old messages' }]
  const hit = slashLib.resolveSlashCommand(cmds, '/COMPACT keep decisions')
  t('slash resolver matches case-insensitively with args', hit && hit.cmd.name === 'compact' && hit.args === 'keep decisions')
  t('slash resolver ignores unknown commands', slashLib.resolveSlashCommand(cmds, '/nope') === null)
  t('slash filter puts prefix matches first', slashLib.filterCommands(cmds, 'co').map((c) => c.name).join(',') === 'compact')
  t('slash filter matches descriptions', slashLib.filterCommands(cmds, 'choose').map((c) => c.name).join(',') === 'model')
}
{
  t('code slash meta has unique names', new Set(codeSlash.SLASH_META.map((c) => c.name)).size === codeSlash.SLASH_META.length)
  const called = []
  const handlers = Object.fromEntries(codeSlash.SLASH_META.map((m) => [m.name, (a) => called.push(m.name + ':' + a)]))
  const extra = [{ name: 'mymod', description: 'mod', run: (a) => called.push('mymod:' + a) }]
  const built = codeSlash.buildSlashCommands(handlers, extra)
  t('code slash builds every meta command plus extras', built.length === codeSlash.SLASH_META.length + 1 && built[built.length - 1].name === 'mymod')
  const resolved = codeSlash.resolveSlashCommand(built, '/clear')
  resolved.cmd.run(resolved.args)
  const resolvedExtra = codeSlash.resolveSlashCommand(built, '/MYMOD hi')
  resolvedExtra.cmd.run(resolvedExtra.args)
  t('code slash dispatches built-ins and extras', called.join('|') === 'clear:|mymod:hi')
  t('code slash keeps handler for every command', codeSlash.SLASH_META.every((m) => typeof handlers[m.name] === 'function'))
}
// ---- chat slash commands ----
{
  const clear = chatSlash.parseChatSlash('/clear')
  t('chat slash parses /clear', clear && clear.name === 'clear' && clear.args === '')
  const upper = chatSlash.parseChatSlash('  /CLEAR now  ')
  t('chat slash is case-insensitive and keeps args', upper && upper.name === 'clear' && upper.args === 'now')
  t('chat slash ignores plain messages', chatSlash.parseChatSlash('hello /clear') === null)
  t('chat built-in clear registered', chatSlash.isChatSlashCommand('clear') && !chatSlash.isChatSlashCommand('nope'))
  const seen = []
  const handlers = { clear: (args, ctx) => { seen.push(args + '@' + ctx.conversationId); return true } }
  t('chat slash runs registered handler with context', chatSlash.runChatSlashCommand('/clear now', { conversationId: 'c1', attachments: [] }, handlers) === true && seen[0] === 'now@c1')
  t('chat slash ignores unknown commands', chatSlash.runChatSlashCommand('/other', { conversationId: 'c1', attachments: [] }, handlers) === null)
  const skill = chatSlash.resolveChatSkill('/MySkill do it', [{ name: 'MySkill', enabled: true }])
  t('chat slash resolves enabled skills', skill && skill.name === 'MySkill' && skill.args === 'do it')
  t('chat slash ignores disabled skills', chatSlash.resolveChatSkill('/off', [{ name: 'off', enabled: false }]) === null)
}

// ---- slash command prompt expansion ----
{
  const ur = utilMod.expandCommandMessage({ role: 'user', content: '/ultrareview', id: 'cmd:ultrareview:abc' })
  t('ultrareview expands to review prompt', ur.includes('review subagents in parallel') && !ur.startsWith('/'))
  const st = utilMod.expandCommandMessage({ role: 'user', content: '/subtask fix the tests', id: 'cmd:subtask:abc' })
  t('subtask expands with task text', st.includes('background subtask') && st.includes('fix the tests'))
  const sk = utilMod.expandCommandMessage({ role: 'user', content: '/my-skill do it', id: 'cmd:skill:my-skill:abc' })
  t('skill command expands to Skill tool', sk.includes('"my-skill" skill (Skill tool)') && sk.includes('do it'))
  t('plain message unchanged', utilMod.expandCommandMessage({ role: 'user', content: 'hello', id: 'u1' }) === 'hello')
}

// ---- sandbox hardening + Artifact Studio depth ----
{
  const p1 = sandbox.buildSandboxProfile('/tmp/project', 'sandbox')
  t('sandbox denies writes outside roots', p1.includes('(deny file-write*') && p1.includes('(require-not (regex'))
  t('sandbox blocks credential stores', p1.includes('(deny file-read*') && p1.includes('.ssh'))
  t('sandbox strict denies network', sandbox.buildSandboxProfile('/tmp/project', 'strict').includes('(deny network*)') && !p1.includes('(deny network*)'))
  const code = sandbox.buildCodeModeProfile('/Applications/Nimbus.app/Contents/MacOS/Nimbus', '/tmp/worker.cjs', ['/Applications/Nimbus.app'])
  t('code-mode sandbox denies network + writes + home', code.includes('(deny network*)') && code.includes('(deny file-write*)') && code.includes('(require-not (subpath (param "ROOT0")))'))
}
{
  const deck = studio.normalizeSlidesDoc({ slides: [
    { id: 'a', layout: 'two-column', title: 'Left and right', body: 'Left column', bullets: ['Right one', 'Right two'], notes: 'Speaker note' },
    { id: 'q', layout: 'quote', title: 'Stay hungry', body: 'Someone' },
    { id: 's', layout: 'section', title: 'Part two', body: 'Subtitle' }
  ] }, 'Deep deck')
  t('studio accepts new slide layouts', deck.slides.length === 3 && deck.slides[0].layout === 'two-column' && deck.slides[0].notes === 'Speaker note' && deck.slides[1].layout === 'quote' && deck.slides[2].layout === 'section')
  const html = studio.renderSlidesHtml(deck, 'Deep deck')
  t('studio new slides render self-contained', html.includes('data-layout="two-column"') && html.includes('data-notes="Speaker note"') && !/https?:\/\//.test(html.replace(/http:\/\/www\.w3\.org[^"']*/g, '')))
  const parsed = studio.parseSlidesHtml(html)
  t('studio new slides parse roundtrip', parsed && parsed.slides.length === 3 && parsed.slides[0].layout === 'two-column' && parsed.slides[0].notes === 'Speaker note' && parsed.slides[1].layout === 'quote')
}
{
  const doc = studio.normalizeDesignDoc({ artboards: [{ id: 'b', name: 'Board', width: 400, height: 300, background: '#fff', elements: [
    { id: 'l', type: 'line', x: 10, y: 10, w: 120, h: 2, stroke: '#111', strokeWidth: 2, rotation: 15, opacity: 0.8 },
    { id: 'a', type: 'arrow', x: 20, y: 40, w: 100, h: 2, stroke: '#f00', locked: true },
    { id: 't', type: 'text', x: 30, y: 70, w: 180, h: 40, text: 'Hi', align: 'center', hidden: true }
  ] }] })
  const els = doc.artboards[0].elements
  t('studio design normalizes new element fields', els.length === 3 && els[0].type === 'line' && els[0].rotation === 15 && els[0].opacity === 0.8 && els[1].type === 'arrow' && els[1].locked === true && els[2].align === 'center' && els[2].hidden === true)
  const html = studio.renderDesignHtml(doc, 'Board')
  t('studio design renders lines/arrows and hidden state', html.includes('<svg') && html.includes('data-type="arrow"') && html.includes('display:none'))
  const parsed = studio.parseDesignHtml(html)
  t('studio design parse roundtrip keeps new fields', parsed && parsed.artboards[0].elements.length === 3 && parsed.artboards[0].elements.some((e) => e.type === 'arrow' && e.locked === true))
}

// ---- multipane layout, watch teach timeline, device UI, per-session storage, offline artifact runtime ----
{
  const l0 = wl.createLayout({ sessionId: 's1' })
  t('layout starts with one pane', wl.panes(l0).length === 1 && l0.focusedPaneId === wl.panes(l0)[0].id)
  const sp = wl.splitPane(l0, { direction: 'right', sessionId: 's2' })
  t('layout split right creates second pane', sp.ok && wl.panes(sp.state).length === 2 && !!wl.findPaneBySession(sp.state, 's2'))
  const dup = wl.splitPane(sp.state, { direction: 'bottom', sessionId: 's2' })
  t('layout refuses duplicate session', !dup.ok && dup.error === 'session_already_open')
  const c1 = wl.closePane(sp.state, wl.panes(sp.state)[0].id)
  t('layout close keeps other pane', c1.ok && wl.panes(c1.state).length === 1)
  const cl = wl.closePane(c1.state)
  t('layout refuses closing last pane', !cl.ok && cl.error === 'cannot_close_last_pane')
  const parsedL = wl.parseLayout(wl.serializeLayout(sp.state))
  t('layout serialize/parse roundtrip', !!parsedL && wl.panes(parsedL).length === 2 && wl.panes(parsedL).map((x) => x.sessionId).sort().join() === 's1,s2')
  t('layout rejects invalid layout JSON', wl.parseLayout('{nope') === null && wl.normalizeLayout({ root: { type: 'split' } }) === null)
  t('layout sidebar collapse flag', wl.setSidebarCollapsed(sp.state, true).state.sidebarCollapsed === true)
  t('layout pane rects cover both panes', Object.keys(wl.paneRects(sp.state)).length === 2)
  const moved = wl.moveFocus(sp.state, 'left')
  t('layout moveFocus left works', moved.ok && wl.panes(sp.state).some((x) => x.id === moved.state.focusedPaneId))
  t('layout max split depth/panes guarded', typeof wl.MAX_PANES === 'number' && wl.MAX_PANES >= 2 && wl.MAX_PANES <= 8)
}
{
  const base = {
    startedAt: 1700000000000, durationMs: 10000, title: 'Demo', description: '',
    frames: [{ file: 'f1.png', t: 1000, ocr: ['Home'] }, { file: 'f2.png', t: 5000, ocr: ['Settings'] }],
    events: [
      { id: 'e1', t: 500, type: 'click', x: 0.5, y: 0.5, button: 'left' },
      { id: 'e2', t: 2000, type: 'key', key: 'a', characters: 'a' },
      { id: 'e3', t: 2100, type: 'key', key: 'b', characters: 'b' },
      { id: 'e4', t: 8000, type: 'app', app: 'Finder' }
    ],
    trim: { startMs: 0, endMs: 10000 }, hiddenEventIds: []
  }
  const tr = wt.trimTimeline({ ...base, trim: { startMs: 1500, endMs: 9000 }, hiddenEventIds: ['e4'] })
  t('watch trim drops out-of-range/hidden events', tr.frames.length === 1 && tr.events.length === 2 && tr.events.every((e) => e.id !== 'e4'))
  const burst = wt.coalesceTypingBursts(base.events)
  t('watch coalesces typing bursts', burst.some((e) => e.type === 'typing' && e.text === 'ab'))
  const md = wt.buildSkillMarkdown(base)
  t('watch skill markdown has steps and events', md.includes('# Demo') && md.includes('Settings') && md.includes('Home') && md.includes('Click'))
  const sec = wt.normalizeWatchEvent({ t: 100, type: 'key', key: 'a', characters: 'secret', secure: true }, 's1')
  t('watch redacts secure input', !!sec && sec.secure === true && sec.characters === undefined)
  t('watch clamps trim range', JSON.stringify(wt.clampTrim({ startMs: -5, endMs: 99999 }, 10000)) === '{"startMs":0,"endMs":10000}')
  t('watch validates patch hidden ids', wt.validateWatchPatch({ hiddenEventIds: ['e1', 'e2'], trim: { startMs: 1000, endMs: 5000 } }, { durationMs: 10000, eventIds: ['e1', 'e2', 'e3'] }).ok === true)
}
{
  const pt = du.mapNormalizedToScreen({ x: 100, y: 50, width: 400, height: 800 }, 0.5, 0.25)
  t('device UI maps normalized coords to screen', pt.x === 300 && pt.y === 250)
  t('device UI parses UI bounds', JSON.stringify(du.parseBoundsAttr('[10,20][110,220]')) === '{"x1":10,"y1":20,"x2":110,"y2":220}')
  const tree = du.parseUiXml('<hierarchy><node text="Settings" resource-id="app:id/title" bounds="[0,0][100,40]" clickable="true"><node text="General" bounds="[0,40][100,80]"/></node></hierarchy>')
  t('device UI parses hierarchy and finds nodes', !!tree && du.flattenUiNodes(tree).length === 2 && du.findUiNodes(tree, 'General').length === 1)
  t('device UI escapes adb input text', du.escapeAdbInputText('a b&c') === 'a%sb\\&c')
  t('device UI validates device identifiers', du.validateAvdName('Pixel_6') === 'Pixel_6' && du.validateBundleId('com.example.app') === 'com.example.app')
  let badAvd = false; try { du.validateAvdName('-bad') } catch { badAvd = true }
  t('device UI rejects unsafe identifiers', badAvd && (() => { try { du.validateSerial('--all'); return false } catch { return true } })())
}
{
  const cfDir = path.join(tmp, 'conv-files-test'); fs.mkdirSync(cfDir, { recursive: true })
  fs.writeFileSync(path.join(cfDir, 'nimbus-conversations.json'), JSON.stringify([{ id: 'c1', title: 'One', messages: [{ id: 'm1', role: 'user', content: 'hello' }], createdAt: 1, updatedAt: 2, cwd: '/tmp', mode: 'chat' }]))
  const cfiles = new cf.ConversationFiles({ dir: cfDir })
  const list = await cfiles.load()
  t('conv files migrates legacy JSON', list.length === 1 && fs.existsSync(path.join(cfDir, 'conversations', 'c1.json')) && fs.existsSync(path.join(cfDir, 'conversations-index.json')) && fs.existsSync(path.join(cfDir, 'nimbus-conversations.json')))
  await cfiles.upsert({ ...list[0], title: 'One updated' })
  await cfiles.upsert({ ...list[0], title: 'Empty write', messages: [] })
  t('conv files upsert keeps messages + only one session file', cfiles.peek().length === 1 && cfiles.peek()[0].messages.length === 1 && fs.readdirSync(path.join(cfDir, 'conversations')).filter((f) => f.endsWith('.json')).length === 1)
  await cfiles.remove('c1')
  t('conv files remove deletes session file', (await cfiles.load()).length === 0 && !fs.existsSync(path.join(cfDir, 'conversations', 'c1.json')))
}
{
  const html = shim.injectArtifactRuntime('<!doctype html><html><head><title>x</title></head><body></body></html>')
  t('artifact runtime injects offline libs + fonts + CSP', html.includes('nimbus-artifact://lib/libs/chart.umd.min.js') && html.includes('nimbus-artifact://lib/libs/mermaid.min.js') && html.includes('nimbus-artifact://lib/fonts/fonts.css') && html.includes('Content-Security-Policy'))
  t('artifact runtime injection is idempotent', shim.injectArtifactRuntime(html) === html)
  const usage = shim.artifactLibsUsed('<script>new Chart(ctx,{})</script><div id="g"></div> mermaid.initialize({}) style="font-family: Inter"')
  t('artifact libs usage detection', usage.chart && usage.mermaid && usage.fonts && !usage.gridjs)
  t('artifact bridge shim exposes libs API', shim.ARTIFACT_BRIDGE_SHIM_JS.includes('loadLibrary') && shim.ARTIFACT_BRIDGE_SHIM_JS.includes('NimbusArtifacts'))
}


// ---- built-in Local MLX model discovery/scanning ----
{
  const sandbox = path.join(tmp, 'local-runtime-test')
  const home = path.join(sandbox, 'home')
  const userData = path.join(home, 'Library', 'Application Support', 'Nimbus')
  const modelsDir = path.join(userData, 'MLXModels')
  fs.mkdirSync(path.join(home, '.cache', 'huggingface', 'hub'), { recursive: true })
  const makeBundle = (dir, opts = {}) => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ model_type: opts.modelType || 'qwen2', quantization_config: opts.bits ? { bits: opts.bits } : undefined, max_position_embeddings: 32768 }))
    fs.writeFileSync(path.join(dir, 'tokenizer.json'), '{}')
    if (opts.index) {
      fs.writeFileSync(path.join(dir, 'model.safetensors.index.json'), JSON.stringify({ weight_map: { a: 'model-00001-of-00002.safetensors', b: 'model-00002-of-00002.safetensors' } }))
      for (const shard of opts.shards || []) fs.writeFileSync(path.join(dir, shard), 'x')
    } else {
      const header = Buffer.from(JSON.stringify({ __metadata__: { format: opts.format || 'mlx' } }))
      const len = Buffer.alloc(8)
      len.writeBigUInt64LE(BigInt(header.length), 0)
      fs.writeFileSync(path.join(dir, 'model.safetensors'), Buffer.concat([len, header]))
    }
  }
  const qwenDir = path.join(modelsDir, 'nimbus-test-qwen-4bit')
  makeBundle(qwenDir, { bits: 4 })
  const report = mlxModels.scan([], userData, home)
  const found = report.models.find((m) => m.id === 'nimbus-test-qwen-4bit')
  t('mlx scan finds model in Nimbus folder', !!found && found.quantizationBits === 4 && found.modelType === 'qwen2')
  t('mlx scan summary includes bits + source', !!found && /4-bit/.test(found.summary) && /Downloaded in Nimbus/.test(found.summary))
  t('mlx resolve model path by id (case-insensitive)', mlxModels.resolveModelPath('NIMBUS-TEST-QWEN-4BIT', [], userData, home) === qwenDir)
  t('mlx resolve absolute path', mlxModels.resolveModelPath(qwenDir, [], userData, home) === qwenDir)
  t('mlx resolve unknown id is null', mlxModels.resolveModelPath('no-such-model', [], userData, home) === null)

  const weightsA = path.join(sandbox, 'plain-models', 'weights-a')
  const weightsB = path.join(sandbox, 'plain-models', 'weights-b')
  makeBundle(weightsA, { format: 'mlx' })
  makeBundle(weightsB, { format: 'pt' })
  t('mlx looksMLX detects safetensors metadata', mlxModels.looksMLX(weightsA) && !mlxModels.looksMLX(weightsB))
  const report2 = mlxModels.scan([path.join(sandbox, 'plain-models')], userData, home)
  t('mlx scan accepts MLX custom weights, skips non-MLX', report2.models.some((m) => m.id === 'weights-a') && !report2.models.some((m) => m.id === 'weights-b') && report2.skipped.some((s) => s.path === weightsB && s.reason === 'not_mlx'))

  const legacyMlx = path.join(modelsDir, 'legacy-mlx')
  makeBundle(legacyMlx, { format: 'pt' })
  t('mlx folder named MLX accepts bundle without metadata', mlxModels.looksMLX(legacyMlx) && mlxModels.resolveModelPath('legacy-mlx', [], userData, home) === legacyMlx)
  fs.rmSync(legacyMlx, { recursive: true, force: true })

  const good = path.join(sandbox, 'sharded', 'good-model')
  makeBundle(good, { index: true, shards: ['model-00001-of-00002.safetensors', 'model-00002-of-00002.safetensors'] })
  t('mlx complete sharded bundle is valid', mlxModels.isValidMLXBundle(good))
  const bad = path.join(sandbox, 'sharded', 'bad-model')
  makeBundle(bad, { index: true, shards: ['model-00001-of-00002.safetensors'] })
  t('mlx incomplete sharded bundle is rejected', !mlxModels.isValidMLXBundle(bad))

  const hub = path.join(sandbox, 'hf-hub')
  const snap = path.join(hub, 'models--mlx-community--Tiny-Test-MLX', 'snapshots', 'abc123')
  makeBundle(snap, { bits: 8 })
  const hfReport = mlxModels.scanRoot({ path: hub, source: 'Hugging Face cache', layout: 'huggingFaceCache' })
  t('mlx scan resolves HF cache snapshot id', hfReport.models.length === 1 && hfReport.models[0].id === 'Tiny-Test-MLX' && hfReport.models[0].source === 'Hugging Face cache')

  const dupRoot = path.join(sandbox, 'dup-root')
  const dupDir = path.join(dupRoot, 'nimbus-test-qwen-4bit')
  makeBundle(dupDir, { bits: 4 })
  const dupReport = mlxModels.scan([dupRoot], userData, home)
  const dupMatches = dupReport.models.filter((m) => m.id === 'nimbus-test-qwen-4bit')
  t('mlx scan dedupes ids keeping Nimbus folder first', dupMatches.length === 1 && dupMatches[0].path === qwenDir)
  t('mlx formatBytes', mlxModels.formatBytes(1536) === '1.5 KB' && mlxModels.formatBytes(0) === '0 B')
}


// ---- mods host path mapping + tool result contract ----
{
  const h = new modsHost.ModHost(path.join(tmp, 'no-worker.js'))
  const claude = path.join(os.homedir(), '.claude')
  const nimbus = path.join(os.homedir(), '.nimbus')
  t('mods host maps .claude/mods exec dir to .nimbus/mods', h.mapPath(path.join(claude, 'mods'), true) === path.join(nimbus, 'mods'))
  t('mods host maps shared mod paths', h.mapPath(path.join(claude, 'mods', 'switches.json')) === path.join(nimbus, 'mods', 'switches.json') && h.mapPath(path.join(claude, 'mods-logs', 'a.log')) === path.join(nimbus, 'mods-logs', 'a.log') && h.mapPath(path.join(claude, 'mods-data', 'a', 'b.json')) === path.join(nimbus, 'mods-data', 'a', 'b.json'))
  t('mods host maps mods-state and handoffs', h.mapPath(path.join(claude, 'mods-state', 'plan-1.json')) === path.join(nimbus, 'mods-state', 'plan-1.json') && h.mapPath(path.join(claude, 'handoffs', '.request-1')) === path.join(nimbus, 'handoffs', '.request-1'))
  const f = path.join(tmp, 'mods-read-fixture.txt')
  fs.writeFileSync(f, 'one\ntwo\nthree')
  const readRes = h.toolResultFor('Read', { file_path: f }, '     1\tone\n     2\ttwo\n     3\tthree')
  t('mods host Read result is structured', readRes.type === 'text' && readRes.file.content.includes('one') && readRes.file.totalLines === 3 && readRes.file.startLine === 1)
  t('mods host Bash result is structured', JSON.stringify(h.toolResultFor('Bash', { command: 'ls' }, 'out')) === JSON.stringify({ stdout: 'out', stderr: '', interrupted: false }))
  t('mods host extracts rewritten tool result text', h.toolResultText({ result: { type: 'text', file: { content: 'notes' } } }) === 'notes' && h.toolResultText({ result: { stdout: 'shell notes' } }) === 'shell notes' && h.toolResultText({ result: 'short-circuit' }) === 'short-circuit' && h.toolResultText({ result: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }) === 'a\nb')
}

console.log(fails ? ('FAILURES=' + fails) : 'ALL PASS')

process.exit(fails ? 1 : 0)
