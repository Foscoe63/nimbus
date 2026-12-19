// Focused tests for Artifact runtime Phase 2 pure modules + injected bridge shim.
// Compiles shared/artifactQuery.ts and shared/artifactBridgeShim.ts with tsc, then asserts.
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-artifact-runtime-'))
const tsc = path.join(root, 'node_modules', '.bin', 'tsc')
const files = ['shared/artifactQuery.ts', 'shared/artifactBridgeShim.ts']
execFileSync(tsc, [...files, '--ignoreConfig', '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop', '--skipLibCheck', '--types', 'node', '--outDir', tmp + '/out'], { cwd: root, stdio: 'inherit' })
try { fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'), 'dir') } catch { /* exists */ }
const req = createRequire(import.meta.url)
const q = req(tmp + '/out/artifactQuery.js')
const shim = req(tmp + '/out/artifactBridgeShim.js')

let fails = 0
const t = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++ }
const throws = (fn, re) => { try { fn(); return false } catch (e) { return re ? re.test(String(e && e.message || e)) : true } }
async function rejects(p, re) { try { await p; return false } catch (e) { return re ? re.test(String(e && e.message || e)) : true } }

// ---- query spec validation ----
const norm = q.normalizeQuerySpec({ where: [['age', '>=', 21], { field: 'tags', op: 'array-contains', value: 'x' }], orderBy: [{ field: 'name', dir: 'desc' }], limit: 5, offset: 1, search: ' hi ' })
t('query normalizes tuple + object filters', norm.where.length === 2 && norm.where[0].field === 'age' && norm.where[1].op === 'array-contains' && norm.orderBy[0].dir === 'desc' && norm.limit === 5 && norm.offset === 1 && norm.search === 'hi')
t('query rejects unknown op', throws(() => q.normalizeQuerySpec({ where: [['a', 'like', 1]] }), /Unsupported where operator/))
t('query rejects both limit + limitToLast', throws(() => q.normalizeQuerySpec({ limit: 2, limitToLast: 2 }), /either limit or limitToLast/))
t('query rejects prototype fields', throws(() => q.normalizeQuerySpec({ where: [['__proto__.x', '==', 1]] }), /Invalid field name/))
t('query rejects in non-array', throws(() => q.normalizeQuerySpec({ where: [['a', 'in', 1]] }), /requires an array/))
t('query rejects too many filters', throws(() => q.normalizeQuerySpec({ where: Array.from({ length: 21 }, (_, i) => ['f' + i, '==', i]) }), /at most/))

// ---- runQuery ----
const records = [
  { id: '1', value: { name: 'Charlie', age: 35, tags: ['a', 'b'], nested: { city: 'Berlin' }, active: true, score: 10 } },
  { id: '2', value: { name: 'alice', age: 28, tags: ['b', 'c'], nested: { city: 'Paris' }, active: false, score: 30 } },
  { id: '3', value: { name: 'Bob', age: 21, tags: ['a'], nested: { city: 'Berlin' }, active: true, score: 20 } },
  { id: '4', value: { name: 'Dave', age: 40, tags: [], nested: { city: 'Lisbon' }, active: false } }
]
const ids = (res) => res.rows.map((r) => r.id).join(',')
t('query where == filters rows', ids(q.runQuery(records, { where: [['active', '==', true]] })) === '1,3')
t('query where != filters rows', ids(q.runQuery(records, { where: [['active', '!=', true]] })) === '2,4')
t('query comparison ops', ids(q.runQuery(records, { where: [['age', '<', 30], ['age', '>=', 21]] })) === '2,3' && ids(q.runQuery(records, { where: [['age', '>', 35]] })) === '4' && ids(q.runQuery(records, { where: [['age', '<=', 28]] })) === '2,3')
t('query in / not-in', ids(q.runQuery(records, { where: [['name', 'in', ['Bob', 'Dave']]] })) === '3,4' && ids(q.runQuery(records, { where: [['name', 'not-in', ['Bob', 'Dave']]] })) === '1,2')
t('query array-contains / any', ids(q.runQuery(records, { where: [['tags', 'array-contains', 'b']] })) === '1,2' && ids(q.runQuery(records, { where: [['tags', 'array-contains-any', ['c', 'zzz']]] })) === '2')
t('query nested field path', ids(q.runQuery(records, { where: [['nested.city', '==', 'Berlin']] })) === '1,3')
t('query orderBy asc/desc + missing last-consistent', ids(q.runQuery(records, { orderBy: [['age', 'asc']] })) === '3,2,1,4' && ids(q.runQuery(records, { orderBy: [['age', 'desc']] })) === '4,1,2,3')
t('query multi orderBy', ids(q.runQuery(records, { where: [['tags', 'array-contains', 'a']], orderBy: [['nested.city', 'asc'], ['age', 'desc']] })) === '1,3')
t('query limit / offset', ids(q.runQuery(records, { orderBy: [['age', 'asc']], limit: 2 })) === '3,2' && ids(q.runQuery(records, { orderBy: [['age', 'asc']], offset: 1, limit: 2 })) === '2,1')
t('query limitToLast', ids(q.runQuery(records, { orderBy: [['age', 'asc']], limitToLast: 2 })) === '1,4')
t('query search text', ids(q.runQuery(records, { search: 'berlin' })) === '1,3' && ids(q.runQuery(records, { search: 'ALI' })) === '2')
const meta = q.runQuery(records, { where: [['active', '==', true]], limit: 1 })
t('query reports total + truncated', meta.rows.length === 1 && meta.total === 2 && meta.truncated === true)

// ---- patches / sentinels ----
const inc = q.increment(2)
t('increment sentinel shape', q.isIncrementSentinel(inc) && inc.__nimbusIncrement === 2 && !q.isDeleteSentinel(inc))
const del = q.deleteField()
t('delete sentinel shape', q.isDeleteSentinel(del) && del.__nimbusDelete === true)
const patched = q.applyPatch({ n: 1, keep: true, nested: { a: 1, b: 2 } }, { n: inc, keep: del, nested: { b: 3 }, added: 'x' })
t('applyPatch increment/delete/nested merge', patched.n === 3 && !('keep' in patched) && patched.nested.a === 1 && patched.nested.b === 3 && patched.added === 'x')
const dotted = q.applyPatch({ a: { b: 1 } }, { 'a.b': q.increment(4), 'a.c': 'new' })
t('applyPatch dot paths', dotted.a.b === 5 && dotted.a.c === 'new')
const setMerge = q.applySet({ a: 1, b: 2 }, { b: q.increment(3), c: 4 }, true)
const setReplace = q.applySet({ a: 1, b: 2 }, { c: q.deleteField(), d: 5 }, false)
t('applySet merge vs replace', setMerge.a === 1 && setMerge.b === 5 && setMerge.c === 4 && !('a' in setReplace) && !('c' in setReplace) && setReplace.d === 5)
const stored = q.resolveStoredValue({ count: q.increment(3), gone: q.deleteField(), ok: true })
t('resolveStoredValue resolves top-level sentinels', stored.count === 3 && !('gone' in stored) && stored.ok === true)

// ---- snapshots + diff ----
const hist = [
  { id: 'h1', collection: 'todos', recordId: 'a', previous: null, hadPrevious: false, at: 100, action: 'put' },
  { id: 'h2', collection: 'todos', recordId: 'a', previous: { title: 'one' }, hadPrevious: true, at: 200, action: 'put' },
  { id: 'h3', collection: 'todos', recordId: 'b', previous: null, hadPrevious: false, at: 300, action: 'put' },
  { id: 'h4', collection: 'todos', recordId: 'a', previous: { title: 'two' }, hadPrevious: true, at: 400, action: 'delete' }
]
const cur = { todos: { b: { value: { title: 'bee' }, updatedAt: 300 } } }
const beforeH4 = q.snapshotCollectionsAt(cur, hist, 'h4')
t('snapshot before history entry restores prior record', beforeH4.todos.a && beforeH4.todos.a.value.title === 'two' && beforeH4.todos.b)
const atTime = q.snapshotCollectionsAt(cur, hist, 150)
t('snapshot at timestamp', atTime.todos.a && atTime.todos.a.value.title === 'one' && !atTime.todos.b)
const init = q.snapshotCollectionsAt(cur, hist, 'h1')
t('snapshot before first history entry is empty', Object.keys(init.todos || {}).length === 0)
const changes = q.diffCollections(beforeH4, cur)
t('diffCollections detects removed record', changes.length === 1 && changes[0].recordId === 'a' && changes[0].change === 'removed' && changes[0].before.title === 'two')

// ---- sample() validation ----
const s1 = q.normalizeSampleInput({ prompt: 'Hi', images: ['data:image/png;base64,iVBORw0KGgo='], modelTier: 'quick', effort: 'low' })
t('sample accepts string prompt', s1.turns.length === 1 && s1.turns[0].role === 'user' && s1.turns[0].content === 'Hi' && s1.images.length === 1 && s1.modelTier === 'quick' && s1.effort === 'low' && s1.cache === true)
const s2 = q.normalizeSampleInput({ turns: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'yo' }], model: 'claude-sonnet-4', cache: false })
t('sample accepts turns + model and cache:false', s2.turns.length === 2 && s2.model === 'claude-sonnet-4' && s2.cache === false && s2.modelTier === 'default')
t('sample rejects invalid role', throws(() => q.normalizeSampleInput({ turns: [{ role: 'tool', content: 'x' }] }), /Invalid turn role/))
t('sample rejects non-string content', throws(() => q.normalizeSampleInput({ turns: [{ role: 'user', content: 1 }] }), /content must be a string/))
t('sample rejects empty turns', throws(() => q.normalizeSampleInput({ turns: [] }), /at least one turn/))
t('sample enforces 256 KiB prompt limit', throws(() => q.normalizeSampleInput({ prompt: 'x'.repeat(256 * 1024 + 1) }), /256 KiB/))
t('sample rejects invalid modelTier', throws(() => q.normalizeSampleInput({ prompt: 'hi', modelTier: 'turbo' }), /Invalid modelTier/))
t('sample rejects invalid effort', throws(() => q.normalizeSampleInput({ prompt: 'hi', effort: 'max' }), /Invalid effort/))
t('sample rejects bad image data URL', throws(() => q.normalizeSampleInput({ prompt: 'hi', images: ['javascript:alert(1)'] }), /data URL/))
t('sample rejects too many images', throws(() => q.normalizeSampleInput({ prompt: 'hi', images: Array.from({ length: 9 }, () => 'data:image/png;base64,AAAA') }), /at most 8/))
t('sample rejects oversized image', throws(() => q.normalizeSampleInput({ prompt: 'hi', images: ['data:image/png;base64,' + 'A'.repeat(8 * 1024 * 1024)] }), /8 MB/))
t('sample rejects tools with clear error', throws(() => q.normalizeSampleInput({ prompt: 'hi', tools: [{ name: 'x' }] }), /does not support tool definitions/))
t('sample accepts empty tools array', q.normalizeSampleInput({ prompt: 'hi', tools: [] }).tools.length === 0)
const k1 = q.sampleCacheKey('art1', s1, 'm1', 'low')
const k2 = q.sampleCacheKey('art1', s1, 'm1', 'low')
const k3 = q.sampleCacheKey('art2', s1, 'm1', 'low')
t('sample cache key stable + artifact/model scoped', k1 === k2 && k1 !== k3 && k1.length === 16)

// ---- assets helpers ----
t('asset allowlist accepts images/video/audio/fonts/docs', q.normalizeAssetType('image/png') === 'image/png' && q.normalizeAssetType('image/jpg', 'a.jpg') === 'image/jpeg' && q.normalizeAssetType('video/webm') === 'video/webm' && q.normalizeAssetType('audio/mp3') === 'audio/mpeg' && q.normalizeAssetType('font/woff2') === 'font/woff2' && q.normalizeAssetType('application/pdf') === 'application/pdf' && q.normalizeAssetType('text/markdown') === 'text/markdown' && q.normalizeAssetType('application/zip') === 'application/zip')
t('asset type inferred from extension when empty/octet', q.normalizeAssetType('', 'song.mp3') === 'audio/mpeg' && q.normalizeAssetType('application/octet-stream', 'data.csv') === 'text/csv')
t('asset rejects disallowed type', throws(() => q.normalizeAssetType('application/x-msdownload', 'evil.exe'), /Unsupported asset type/) && throws(() => q.normalizeAssetType('text/html', 'page.html'), /Unsupported asset type/))
t('asset name sanitized against traversal/control', q.sanitizeAssetName('../../etc/pa ss\u0000wd?.png') === 'pa-sswd-.png' && q.sanitizeAssetName('', 'image/png') === 'asset.png')
const va = q.validateAsset('image/png', 'photo.png', 100)
const vsvg = q.validateAsset('image/svg+xml', 'logo.svg', 1024)
t('validateAsset returns normalized metadata', va.type === 'image/png' && va.name === 'photo.png' && va.size === 100 && vsvg.type === 'image/svg+xml')
t('validateAsset enforces 32MB / SVG 2MB limits', throws(() => q.validateAsset('image/png', 'big.png', 32 * 1024 * 1024 + 1), /32 MB/) && throws(() => q.validateAsset('image/svg+xml', 'big.svg', 2 * 1024 * 1024 + 1), /2 MB/) && !throws(() => q.validateAsset('image/svg+xml', 'ok.svg', 2 * 1024 * 1024)))
t('asset id parsed from url or raw id', q.assetIdFromRef('nimbus-artifact://preview/abc/assets/a1b2c3d4e5f6/pic.png') === 'a1b2c3d4e5f6' && q.assetIdFromRef('A1B2C3D4E5F6') === 'a1b2c3d4e5f6')
t('asset id rejects traversal/invalid', throws(() => q.assetIdFromRef('../x'), /Invalid asset id/) && throws(() => q.assetIdFromRef(''), /required/))
t('buildAssetUrl encodes name', q.buildAssetUrl('nimbus-artifact://preview', 'a1b2c3d4e5f6', 'my file.png') === 'nimbus-artifact://preview/assets/a1b2c3d4e5f6/my%20file.png')

// ---- capabilities ----
t('capability labels include device caps', ['camera', 'microphone', 'geolocation', 'midi', 'speech', 'screenshare', 'motion', 'notifications', 'notify'].every((c) => q.isArtifactCapability(c) && typeof q.ARTIFACT_CAPABILITY_LABELS[c] === 'string'))
t('notifications aliases to notify', q.canonicalCapability('notifications') === 'notify' && q.canonicalCapability('camera') === 'camera')
t('device permission mapping', JSON.stringify(q.capabilitiesForDevicePermission('media', { mediaTypes: ['audio'] })) === '["microphone"]' && JSON.stringify(q.capabilitiesForDevicePermission('media', { mediaTypes: ['audio', 'video'] })) === '["microphone","camera"]' && JSON.stringify(q.capabilitiesForDevicePermission('geolocation')) === '["geolocation"]' && JSON.stringify(q.capabilitiesForDevicePermission('midiSysex')) === '["midi"]' && JSON.stringify(q.capabilitiesForDevicePermission('display-capture')) === '["screenshare"]' && JSON.stringify(q.capabilitiesForDevicePermission('notifications')) === '["notify"]' && JSON.stringify(q.capabilitiesForDevicePermission('speechRecognition')) === '["speech"]' && JSON.stringify(q.capabilitiesForDevicePermission('gyroscope')) === '["motion"]' && q.capabilitiesForDevicePermission('unknown-perm') === null)

// ---- bridge shim runtime smoke test (vm sandbox) ----
async function shimSmoke() {
  const listeners = {}
  const messages = []
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    URL,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    Blob: globalThis.Blob,
    parent: { postMessage: (msg) => messages.push(msg) },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 },
    document: {
      head: { appendChild: () => {} },
      documentElement: { appendChild: () => {} },
      body: { appendChild: () => {} },
      createElement: () => ({ style: {}, setAttribute: () => {}, removeAttribute: () => {}, click: () => {}, remove: () => {} }),
      addEventListener: () => {},
      querySelector: () => null
    }
  }
  sandbox.window = sandbox
  sandbox.window.addEventListener = (type, fn) => { (listeners[type] || (listeners[type] = [])).push(fn) }
  sandbox.window.removeEventListener = () => {}
  const previewToken = '0123456789abcdef0123456789abcdef'
  sandbox.window.location = { protocol: 'nimbus-artifact:', hostname: 'preview', host: 'preview', origin: 'nimbus-artifact://preview', pathname: '/' + previewToken + '/index.html' }
  sandbox.window.getSelection = () => null
  sandbox.self = sandbox
  vm.runInNewContext(shim.ARTIFACT_BRIDGE_SHIM_JS, sandbox)
  const na = sandbox.window.NimbusArtifacts
  const okShape = na && typeof na.sample === 'function' && typeof sandbox.window.sample === 'function' &&
    typeof na.db.query === 'function' && typeof na.db.increment === 'function' && typeof na.db.deleteField === 'function' &&
    typeof na.db.transaction === 'function' && typeof na.db.batch === 'function' && typeof na.db.diff === 'function' && typeof na.db.restoreCheckpoint === 'function' &&
    typeof na.collection('x').where === 'function' && typeof na.collection('x').orderBy === 'function' && typeof na.collection('x').limit === 'function' &&
    typeof na.collection('x').doc('d').get === 'function' && typeof na.collection('x').doc('d').set === 'function' && typeof na.collection('x').doc('d').update === 'function' && typeof na.collection('x').doc('d').onSnapshot === 'function' &&
    typeof na.assets.upload === 'function' && typeof na.assets.list === 'function' && typeof na.assets.delete === 'function' &&
    typeof na.permissions.request === 'function' && typeof na.permissions.state === 'function' && typeof na.permissions.list === 'function' && typeof na.permissions.camera === 'function' &&
    typeof na.projectFiles.list === 'function' && typeof na.projectFiles.read === 'function'
  t('shim installs NimbusArtifacts Phase 2 API surface + window.sample', okShape)
  const deliver = (msg) => { for (const fn of listeners.message || []) fn({ data: msg }) }
  // query request
  const p = na.collection('todos').where('done', '==', false).orderBy('title', 'asc').limit(3).get()
  const qreq = messages.find((m) => m.op === 'db.query')
  t('shim query builder sends db.query spec', !!qreq && qreq.payload.collection === 'todos' && qreq.payload.spec.where[0].field === 'done' && qreq.payload.spec.where[0].op === '==' && qreq.payload.spec.orderBy[0].dir === 'asc' && qreq.payload.spec.limit === 3)
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: qreq.id, value: { rows: [{ id: '1', value: { title: 'a' } }], total: 1, truncated: false } })
  const rows = await p
  t('shim query get() resolves rows', rows.length === 1 && rows[0].id === '1')
  // db.query alias
  const p2 = na.db.query('todos', { where: [['done', '==', true]], orderBy: { field: 'n', dir: 'desc' }, limitToLast: 2, search: 'x' })
  const before2 = messages.length
  const p2get = p2.get()
  const qreq2 = messages.slice(before2).find((m) => m.op === 'db.query')
  t('shim db.query alias builds query', !!qreq2 && qreq2.payload.spec.where[0].op === '==' && qreq2.payload.spec.orderBy[0].dir === 'desc' && qreq2.payload.spec.limitToLast === 2 && qreq2.payload.spec.search === 'x')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: qreq2.id, value: { rows: [], total: 0, truncated: false } })
  await p2get
  // doc requests
  const dset = na.collection('todos').doc('d1').set({ title: 'x', count: na.db.increment(2) })
  const setReq = messages.find((m) => m.op === 'db.set')
  t('shim doc.set sends set with increment sentinel', !!setReq && setReq.payload.id === 'd1' && setReq.payload.merge === false && setReq.payload.value.count.__nimbusIncrement === 2)
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: setReq.id, value: { id: 'd1', updatedAt: 1 } })
  await dset
  const dup = na.collection('todos').doc('d1').update({ count: na.db.increment(1), gone: na.db.deleteField() })
  const updReq = messages.find((m) => m.op === 'db.update')
  t('shim doc.update sends patch sentinels', !!updReq && updReq.payload.patch.count.__nimbusIncrement === 1 && updReq.payload.patch.gone.__nimbusDelete === true)
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: updReq.id, value: { id: 'd1', updatedAt: 2 } })
  await dup
  // onSnapshot (query) -> subscribe, initial snapshot, unsubscribe
  let snapRows = null
  const unsub = na.collection('todos').where('done', '==', false).onSnapshot((r) => { snapRows = r })
  const subReq = messages.find((m) => m.op === 'db.subscribe')
  t('shim onSnapshot returns unsubscribe + sends subscribe', typeof unsub === 'function' && !!subReq && subReq.payload.kind === 'query' && subReq.payload.spec.where[0].field === 'done')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'snapshot', subId: subReq.payload.subId, kind: 'query', rows: [{ id: '9', value: { n: 1 } }] })
  t('shim snapshot handler receives rows', Array.isArray(snapRows) && snapRows[0].id === '9')
  unsub()
  const unsubReq = messages.filter((m) => m.op === 'db.unsubscribe').pop()
  t('shim unsubscribe notifies bridge', !!unsubReq && unsubReq.payload.subId === subReq.payload.subId)
  // doc onSnapshot
  let docVal = undefined
  const unsubDoc = na.collection('todos').doc('d1').onSnapshot((v) => { docVal = v })
  const docSub = messages.filter((m) => m.op === 'db.subscribe').pop()
  deliver({ __nimbusArtifact: true, runtime: true, type: 'snapshot', subId: docSub.payload.subId, kind: 'doc', value: { title: 'hi' } })
  t('shim doc.onSnapshot receives document value', !!docVal && docVal.title === 'hi' && docSub.payload.kind === 'doc' && docSub.payload.id === 'd1')
  unsubDoc()
  // subscription cap 32
  const unsubs = []
  for (let i = 0; i < 32; i++) unsubs.push(na.collection('todos').onSnapshot(() => {}))
  let capErr = false
  try { na.collection('todos').onSnapshot(() => {}) } catch (e) { capErr = /Subscription limit reached/.test(String(e.message)) }
  t('shim enforces 32 subscription cap', capErr)
  for (const u of unsubs) u()
  // transaction
  const txp = na.db.batch([{ op: 'put', collection: 'todos', id: 'a', value: { x: 1 } }])
  const txReq = messages.find((m) => m.op === 'db.tx')
  t('shim batch sends db.tx', !!txReq && txReq.payload.ops.length === 1)
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: txReq.id, value: { applied: 1, results: [{ ok: true, op: 'put', id: 'a' }] } })
  const txRes = await txp
  t('shim batch resolves per-op results', txRes.applied === 1 && txRes.results[0].id === 'a')
  const txCb = na.db.transaction((tx) => tx.put('todos', 'b', { y: 2 }).update('todos', 'a', { x: na.db.increment(1) }))
  const txReq2 = messages.filter((m) => m.op === 'db.tx').pop()
  t('shim transaction callback builds ops', txReq2.payload.ops.length === 2 && txReq2.payload.ops[1].op === 'update')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: txReq2.id, value: { applied: 2, results: [] } })
  await txCb
  // sample streaming
  let streamed = ''
  const sp = na.sample('hello', { onText: (s) => { streamed += s }, modelTier: 'quick', effort: 'low' })
  await new Promise((r) => setImmediate(r))
  const sampleReq = messages.find((m) => m.op === 'sample')
  t('shim sample sends request with turns', !!sampleReq && sampleReq.payload.turns[0].content === 'hello' && sampleReq.payload.modelTier === 'quick' && sampleReq.payload.effort === 'low')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'sample-event', requestId: sampleReq.payload.requestId, event: { type: 'delta', content: 'hel' } })
  deliver({ __nimbusArtifact: true, runtime: true, type: 'sample-event', requestId: sampleReq.payload.requestId, event: { type: 'delta', content: 'lo' } })
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: sampleReq.id, value: { text: 'hello', cached: false } })
  const sampleText = await sp
  t('shim sample streams onText + resolves final text', sampleText === 'hello' && streamed === 'hello')
  const spBad = na.sample('x', { images: ['not-a-data-url'] })
  t('shim sample rejects invalid image before IPC', await rejects(spBad, /data URL/))
  // assets upload (base64 string) + url built from preview origin
  const up = na.assets.upload('iVBORw0KGgo=', { type: 'image/png', name: 'pic.png' })
  await new Promise((r) => setImmediate(r))
  const upReq = messages.find((m) => m.op === 'assets.upload')
  t('shim assets.upload sends data URL + type', !!upReq && upReq.payload.type === 'image/png' && upReq.payload.name === 'pic.png' && upReq.payload.data === 'data:image/png;base64,iVBORw0KGgo=')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: upReq.id, value: { id: 'a1b2c3d4e5f6', name: 'pic.png', type: 'image/png', size: 8, createdAt: 5 } })
  const asset = await up
  const expectedAssetUrl = 'nimbus-artifact://preview/' + previewToken + '/assets/a1b2c3d4e5f6/pic.png'
  t('shim assets.upload resolves preview asset URL', asset.url === expectedAssetUrl && asset.id === 'a1b2c3d4e5f6')
  const al = na.assets.list()
  const listReq = messages.find((m) => m.op === 'assets.list')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: listReq.id, value: [{ id: 'a1b2c3d4e5f6', name: 'pic.png', type: 'image/png', size: 8, createdAt: 5 }] })
  const listed = await al
  t('shim assets.list resolves URLs', listed[0].url === expectedAssetUrl)
  // permissions
  const pr = na.permissions.request('camera')
  const permReq = messages.filter((m) => m.op === 'permission').pop()
  t('shim permissions.request sends capability', !!permReq && permReq.payload.capability === 'camera')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: permReq.id, value: true })
  t('shim permissions.request resolves grant', (await pr) === true)
  const ps = na.permissions.state('camera')
  const pstateReq = messages.find((m) => m.op === 'permission.state')
  t('shim permissions.state sends capability', !!pstateReq && pstateReq.payload.capability === 'camera')
  deliver({ __nimbusArtifact: true, runtime: true, type: 'response', id: pstateReq.id, value: 'granted' })
  t('shim permissions.state resolves state', (await ps) === 'granted')
}
await shimSmoke()

console.log(fails ? ('FAILURES=' + fails) : 'ALL PASS')
process.exit(fails ? 1 : 0)
