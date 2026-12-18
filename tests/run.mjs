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
const files = ['src/lib/segments.ts', 'src/lib/toolSummary.ts', 'src/lib/estimate.ts', 'src/lib/skillProfiles.ts', 'electron/agent/stuck.ts', 'electron/agent/artifacts.ts', 'electron/agent/compact.ts', 'electron/agent/trace.ts', 'electron/mods/archive.ts', 'shared/shortcuts.ts', 'shared/modContract.ts', 'src/lib/diffComments.ts', 'electron/agent/retry.ts', 'electron/agent/checkpoints.ts', 'src/lib/i18n/index.ts', 'src/lib/i18n/catalogs.ts', 'electron/services/i18n.ts', 'src/lib/mcpPresets.ts', 'shared/artifactStudio.ts', 'electron/agent/pptxModel.ts', 'electron/services/artifactApp.ts', 'src/components/code/util.ts']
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
const artifactApp = req(tmp + '/out/electron/services/artifactApp.js')
const utilMod = req(tmp + '/out/src/components/code/util.js')
const mi18n = req(tmp + '/out/electron/services/i18n.js')
const presets = req(tmp + '/out/src/lib/mcpPresets.js')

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

console.log(fails ? ('FAILURES=' + fails) : 'ALL PASS')
process.exit(fails ? 1 : 0)
