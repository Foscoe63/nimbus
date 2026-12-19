// Service-level tests for electron/services/artifacts.ts Phase 2 additions (DB transactions/query/diff/restore,
// blob assets, read-only project files, capability permissions) using transpiled modules + mocked Electron.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-artifact-service-'))
const req = createRequire(import.meta.url)
const sucrase = req('sucrase')
const Module = req('module')

function emit(rel, outRel) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8')
  const out = sucrase.transform(src, { transforms: ['typescript', 'imports'] }).code
  const dest = path.join(tmp, 'out', outRel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, out)
}
emit('shared/artifactQuery.ts', 'shared/artifactQuery.js')
emit('electron/agent/artifacts.ts', 'electron/agent/artifacts.js')
emit('electron/services/artifacts.ts', 'electron/services/artifacts.js')

const rootDir = path.join(tmp, 'artifacts-root')
fs.mkdirSync(rootDir, { recursive: true })
let dialogResponses = [0]
let dialogCalls = 0
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => tmp },
      BrowserWindow: { getFocusedWindow: () => null },
      dialog: { showMessageBox: async (opts) => { dialogCalls++; return { response: dialogResponses.length ? dialogResponses.shift() : 1 } } }
    }
  }
  if (parent && parent.filename.endsWith(path.join('electron', 'services', 'artifacts.js'))) {
    if (request === '../store') return { getConfigSync: () => ({ artifacts: { folder: rootDir }, theme: 'dark' }) }
    if (request === './artifactLibs') return { standaloneArtifactHtml: (s) => s }
  }
  return origLoad.apply(this, arguments)
}

const svc = req(path.join(tmp, 'out', 'electron', 'services', 'artifacts.js'))
let fails = 0
const t = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++ }
const throws = (fn, re) => { try { fn(); return false } catch (e) { return re ? re.test(String(e && e.message || e)) : true } }

const art = svc.artifactCreate('app', 'Runtime Test')
const id = art.id
t('service creates artifact for runtime tests', !!id && fs.existsSync(art.dir))

// ---- DB CRUD + query ----
svc.artifactDbPut(id, 'todos', 'a', { title: 'Alpha', done: false, priority: 2, tags: ['x'] })
svc.artifactDbPut(id, 'todos', 'b', { title: 'Beta', done: true, priority: 1, tags: ['x', 'y'] })
svc.artifactDbPut(id, 'todos', 'c', { title: 'Gamma', done: false, priority: 3, tags: [] })
let res = svc.artifactDbQuery(id, { collection: 'todos', where: [['done', '==', false]], orderBy: [['priority', 'desc']], limit: 1 })
t('service db query filters/sorts/limits', res.rows.length === 1 && res.rows[0].id === 'c' && res.total === 2 && res.truncated === true)
res = svc.artifactDbQuery(id, { collection: 'todos', where: [['tags', 'array-contains', 'y']], search: 'bet' })
t('service db query array-contains + search', res.rows.length === 1 && res.rows[0].id === 'b')
res = svc.artifactDbQuery(id, { collection: 'todos', where: [['priority', 'in', [1, 3]]], orderBy: [['priority', 'asc']], limitToLast: 1 })
t('service db query in + limitToLast', res.rows.length === 1 && res.rows[0].id === 'c')
t('service db query rejects invalid operator', throws(() => svc.artifactDbQuery(id, { collection: 'todos', where: [['x', '~', 1]] }), /Unsupported where/))
t('service db query rejects invalid collection', throws(() => svc.artifactDbQuery(id, { collection: '../x' }), /Invalid collection/))

// ---- update / increment / delete / set merge ----
let upd = svc.artifactDbUpdate(id, 'todos', 'a', { priority: { __nimbusIncrement: 5 }, temp: 'remove-me' })
t('service db update increments', upd.value.priority === 7)
upd = svc.artifactDbUpdate(id, 'todos', 'a', { temp: { __nimbusDelete: true }, nested: { x: 1 } })
t('service db update deletes field + merges nested', !('temp' in upd.value) && upd.value.nested.x === 1)
t('service db update missing doc errors', throws(() => svc.artifactDbUpdate(id, 'todos', 'nope', { x: 1 }), /Document not found/))
svc.artifactDbSet(id, 'todos', 'a', { priority: { __nimbusIncrement: 1 }, merged: true }, { merge: true })
t('service db set merge keeps fields', svc.artifactDbGet(id, 'todos', 'a').priority === 8 && svc.artifactDbGet(id, 'todos', 'a').merged === true)

// ---- transactions ----
const tx = svc.artifactDbTransaction(id, [
  { op: 'put', collection: 'todos', id: 'd', value: { title: 'Delta', done: false, priority: 4 } },
  { op: 'update', collection: 'todos', id: 'd', value: { priority: { __nimbusIncrement: 2 } } },
  { op: 'add', collection: 'todos', value: { title: 'Auto', done: false, priority: 9 } },
  { op: 'set', collection: 'todos', id: 'a', value: { tag: 'merged' }, merge: true },
  { op: 'delete', collection: 'todos', id: 'b' },
  { op: 'clear', collection: 'scratch' }
])
t('service transaction returns per-op results', tx.applied === 6 && tx.results.length === 6 && tx.results[0].op === 'put' && tx.results[0].id === 'd' && tx.results[1].op === 'update' && typeof tx.results[2].id === 'string' && tx.results[4].deleted === true && tx.results[5].cleared === 0)
t('service transaction applied updates atomically', svc.artifactDbGet(id, 'todos', 'd').priority === 6 && svc.artifactDbGet(id, 'todos', 'a').tag === 'merged' && svc.artifactDbGet(id, 'todos', 'b') === null)
const beforeCount = svc.artifactDbQuery(id, { collection: 'todos' }).total
try { svc.artifactDbTransaction(id, [{ op: 'put', collection: 'todos', id: 'e', value: { title: 'E' } }, { op: 'update', collection: 'todos', id: 'missing', value: { x: 1 } }]) } catch { /* expected */ }
t('service transaction rolls back on failure', svc.artifactDbQuery(id, { collection: 'todos' }).total === beforeCount && svc.artifactDbGet(id, 'todos', 'e') === null)
t('service transaction rejects >500 ops', throws(() => svc.artifactDbTransaction(id, Array.from({ length: 501 }, () => ({ op: 'clear', collection: 'x' }))), /at most 500/))

// ---- diff + restoreCheckpoint ----
const hist = svc.artifactDbHistory(id, 'todos', 'a')
const beforeLast = svc.artifactDbGet(id, 'todos', 'a')
svc.artifactDbPut(id, 'todos', 'a', { title: 'Alpha v2', done: true, priority: 99 })
const diff = svc.artifactDbDiff(id, { from: svc.artifactDbHistory(id, 'todos', 'a')[0].id, collection: 'todos' })
t('service db diff reports changes', diff.changes.some((c) => c.recordId === 'a' && c.change === 'changed' && c.before.title === 'Alpha' && c.after.title === 'Alpha v2'))
const badPoint = svc.artifactDbHistory(id, 'todos', 'a')[0].id
const restored = svc.artifactDbRestoreCheckpoint(id, { historyId: badPoint })
const afterRestore = svc.artifactDbGet(id, 'todos', 'a')
t('service restoreCheckpoint reverts to before history point', restored.restored && restored.changed >= 1 && afterRestore.title === beforeLast.title && afterRestore.priority === beforeLast.priority)
t('service restoreCheckpoint requires point', throws(() => svc.artifactDbRestoreCheckpoint(id, {}), /historyId or timestamp/))

// ---- blob assets ----
const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64')
const asset = svc.artifactAssetUpload(id, { name: '..\\pics/my photo.png', type: 'image/png', data: 'data:image/png;base64,' + pngB64 })
t('service asset upload sanitizes name + stores meta', asset.id && asset.name === 'my-photo.png' && asset.type === 'image/png' && asset.size === 12 && asset.id.length === 17)
const listed = svc.artifactAssetList(id)
t('service asset list returns uploaded asset', listed.length === 1 && listed[0].id === asset.id)
const read = svc.artifactAssetRead(id, asset.id)
t('service asset read returns bytes + content type', !!read && read.contentType === 'image/png' && read.body.length === 12 && read.body[0] === 0x89)
t('service asset read rejects bad id', svc.artifactAssetRead(id, '../x') === null && svc.artifactAssetRead(id, 'a1b2c3') === null)
t('service asset upload rejects unsupported type', throws(() => svc.artifactAssetUpload(id, { name: 'x.exe', type: 'application/x-msdownload', data: pngB64 }), /Unsupported asset type/))
t('service asset upload rejects SVG > 2MB', throws(() => svc.artifactAssetUpload(id, { name: 'big.svg', type: 'image/svg+xml', data: Buffer.alloc(2 * 1024 * 1024 + 1, 0x3c).toString('base64') }), /2 MB/))
t('service asset upload rejects invalid base64', throws(() => svc.artifactAssetUpload(id, { name: 'x.png', type: 'image/png', data: '!!!not-base64!!!' }), /valid base64/))
const del = svc.artifactAssetDelete(id, 'nimbus-artifact://preview/abc/assets/' + asset.id + '/my-photo.png')
t('service asset delete accepts asset URL', del === true && svc.artifactAssetList(id).length === 0 && svc.artifactAssetRead(id, asset.id) === null)
t('service asset delete unknown returns false', svc.artifactAssetDelete(id, 'a1b2c3d4e5f6') === false)

// ---- project/ read-only files ----
const projDir = path.join(art.dir, 'project')
fs.mkdirSync(path.join(projDir, 'sub'), { recursive: true })
fs.writeFileSync(path.join(projDir, 'README.md'), '# Project notes')
fs.writeFileSync(path.join(projDir, 'sub', 'data.json'), '{"a":1}')
const pList = svc.artifactProjectFileList(id)
t('service project file list walks project/', pList.join(',') === 'project/README.md,project/sub/data.json')
t('service project file read returns text', svc.artifactProjectFileRead(id, 'project/README.md') === '# Project notes' && svc.artifactProjectFileRead(id, 'sub/data.json') === '{"a":1}')
t('service project file read blocks traversal', throws(() => svc.artifactProjectFileRead(id, '../artifact.json'), /hidden or parent|escapes/) && throws(() => svc.artifactProjectFileRead(id, 'project/../../etc/passwd'), /hidden or parent|escapes/))

// ---- permissions (new device capabilities + cache state) ----
t('service permission state starts prompt', svc.artifactPermissionState(id, 'camera') === 'prompt' && svc.hasArtifactCapabilityGrant(id, 'camera') === false)
dialogResponses = [0, 1]
const allowCam = await svc.artifactPermission(id, 'camera')
const denyMidi = await svc.artifactPermission(id, 'midi')
t('service permission prompts for camera/midi and caches', allowCam === true && denyMidi === false && dialogCalls === 2 && svc.artifactPermissionState(id, 'camera') === 'granted' && svc.artifactPermissionState(id, 'midi') === 'denied' && svc.hasArtifactCapabilityGrant(id, 'camera') === true && svc.hasArtifactCapabilityGrant(id, 'midi') === false)
dialogResponses.push(0)
const allowNotify = await svc.artifactPermission(id, 'notifications')
t('service notifications aliases notify capability', allowNotify === true && svc.hasArtifactCapabilityGrant(id, 'notify') === true && svc.artifactPermissionState(id, 'notify') === 'granted' && svc.artifactPermissionState(id, 'notifications') === 'granted')
const plist = svc.artifactPermissionList(id)
t('service permission list includes capabilities + states', plist.some((p) => p.capability === 'camera' && p.state === 'granted') && plist.some((p) => p.capability === 'geolocation' && p.state === 'prompt'))
t('service permission rejects unknown capability', throws(() => svc.artifactPermissionState(id, 'launch-missiles'), /Unknown artifact capability/))
svc.artifactPermissionReset(id)
t('service permission reset clears session cache', svc.artifactPermissionState(id, 'camera') === 'prompt' && svc.hasArtifactCapabilityGrant(id, 'camera') === false)

console.log(fails ? ('FAILURES=' + fails) : 'ALL PASS')
process.exit(fails ? 1 : 0)
