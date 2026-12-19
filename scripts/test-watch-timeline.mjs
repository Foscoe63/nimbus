// Unit tests for shared/watchTimeline.ts (pure module) — temp tsc compile + node.
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-watch-timeline-'))
const tsc = path.join(root, 'node_modules', '.bin', 'tsc')
execFileSync(tsc, ['shared/watchTimeline.ts', '--ignoreConfig', '--module', 'commonjs', '--target', 'es2022', '--strict', '--esModuleInterop', '--skipLibCheck', '--types', 'node', '--outDir', tmp + '/out'], { cwd: root, stdio: 'inherit' })
const req = createRequire(import.meta.url)
const wt = req(tmp + '/out/watchTimeline.js')

let fails = 0
const t = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++ }

const startedAt = 1700000000000
const session = {
  id: 'wr-1',
  title: 'Make a coffee',
  description: 'Demo workflow',
  startedAt,
  endedAt: startedAt + 10000,
  durationMs: 10000,
  trim: { startMs: 1500, endMs: 8500 },
  hiddenEventIds: ['ev-hidden'],
  frames: [
    { file: 'frame-0001.png', t: 0, ocr: ['Home Screen', 'Coffee'] },
    { file: 'frame-0002.png', t: 2000, ocr: ['Recipes', 'Espresso'] },
    { file: 'frame-0003.png', t: 4000, ocr: ['Recipes', 'Espresso'] },
    { file: 'frame-0004.png', t: 6000, ocr: ['Brewing', 'Done'] },
    { file: 'frame-0005.png', t: 9000, ocr: ['Late frame'] }
  ],
  events: [
    { id: 'e1', t: 500, type: 'click', x: 1, y: 2, button: 'left' }, // outside trim
    { id: 'e2', t: 2000, type: 'app', app: 'Safari', bundleId: 'com.apple.Safari' },
    { id: 'e3', t: 2200, type: 'click', x: 420, y: 310, button: 'left' },
    { id: 'e4', t: 2400, type: 'key', keyCode: 0, key: 'H', modifiers: [], characters: 'H', app: 'Safari' },
    { id: 'e5', t: 2500, type: 'key', keyCode: 0, key: 'E', modifiers: [], characters: 'e', app: 'Safari' },
    { id: 'e6', t: 2600, type: 'key', keyCode: 0, key: 'L', modifiers: [], characters: 'l', app: 'Safari' },
    { id: 'e7', t: 2700, type: 'key', keyCode: 0, key: 'L', modifiers: [], characters: 'l', app: 'Safari' },
    { id: 'e8', t: 2800, type: 'key', keyCode: 0, key: 'O', modifiers: [], characters: 'o', app: 'Safari' },
    { id: 'e9', t: 3200, type: 'key', keyCode: 1, key: 'S', modifiers: ['cmd'], characters: 's' },
    { id: 'ev-hidden', t: 3500, type: 'click', x: 9, y: 9, button: 'left' },
    { id: 'e10', t: 4500, type: 'voice', text: 'Now click brew', source: 'speech' },
    { id: 'e11', t: 5000, type: 'secure', active: true, secure: true },
    { id: 'e12', t: 5200, type: 'key', keyCode: 0, key: 'X', modifiers: [], characters: 'secret', secure: true },
    { id: 'e13', t: 5500, type: 'typing', text: 'typed burst', keyCount: 2, startMs: 5400, endMs: 5500 },
    { id: 'e14', t: 9500, type: 'click', x: 5, y: 5 } // outside trim
  ]
}

// clampTrim
const ct = wt.clampTrim({ startMs: -200, endMs: 99999 }, 10000)
t('clampTrim clamps range', ct.startMs === 0 && ct.endMs === 10000)
t('clampTrim swaps inverted', JSON.stringify(wt.clampTrim({ startMs: 8000, endMs: 2000 }, 10000)) === JSON.stringify({ startMs: 2000, endMs: 8000 }))

// trimTimeline
const tl = wt.trimTimeline(session)
t('trim excludes outside events', !tl.events.some((e) => e.id === 'e1') && !tl.events.some((e) => e.id === 'e14'))
t('trim drops hidden events', !tl.events.some((e) => e.id === 'ev-hidden'))
t('trim excludes outside frames', tl.frames.length === 3 && tl.frames.every((f) => f.t >= 1500 && f.t <= 8500))
t('trim keeps inclusive boundary events', wt.isEventInTrim({ t: 1500 }, { startMs: 1500, endMs: 8500 }) && wt.isEventInTrim({ t: 8500 }, { startMs: 1500, endMs: 8500 }))

// dropHiddenEvents
const dropped = wt.dropHiddenEvents(session.events, ['e2', 'missing'])
t('dropHiddenEvents removes ids', dropped.length === session.events.length - 1 && !dropped.some((e) => e.id === 'e2'))

// coalesceTypingBursts
const coalesced = wt.coalesceTypingBursts(wt.filterEventsByTrim(session.events, session.trim))
const burst = coalesced.find((e) => e.type === 'typing' && e.source === 'keys')
t('coalesce merges plain typing into burst', !!burst && burst.text === 'Hello' && burst.keyCount === 5)
t('coalesce tracks keyIds for hiding', !!burst && burst.keyIds.join(',') === 'e4,e5,e6,e7,e8')
t('coalesce keeps cmd shortcut separate', coalesced.some((e) => e.type === 'key' && e.id === 'e9'))
t('coalesce ignores secure keys', !coalesced.some((e) => e.type === 'typing' && (e.text || '').includes('secret')))
const typedWithPause = wt.coalesceTypingBursts([
  { id: 'k1', t: 0, type: 'key', characters: 'a', modifiers: [] },
  { id: 'k2', t: 100, type: 'key', characters: 'b', modifiers: [] },
  { id: 'k3', t: 5000, type: 'key', characters: 'c', modifiers: [] }
])
t('coalesce splits on long gap', typedWithPause.filter((e) => e.type === 'typing').length === 2 && typedWithPause[0].text === 'ab')
const noChars = wt.coalesceTypingBursts([{ id: 'k1', t: 0, type: 'key', keyCode: 36, key: 'Return', modifiers: [] }])
t('coalesce keeps non-printable key as key', noChars.length === 1 && noChars[0].type === 'key')

// normalizeWatchEvent redaction
const red = wt.normalizeWatchEvent({ type: 'key', t: 10, keyCode: 4, characters: 'secret', secure: true, id: 's1' })
t('normalize redacts characters on secure key', !!red && red.characters === undefined && red.secure === true)
const secEv = wt.normalizeWatchEvent({ type: 'secure', t: 20, active: true })
t('normalize secure marker', !!secEv && secEv.type === 'secure' && secEv.active === true)
t('normalize rejects unknown type', wt.normalizeWatchEvent({ type: 'bogus', t: 1 }) === null)
const keyEv = wt.normalizeWatchEvent({ type: 'key', t: 30, keyCode: 0, characters: 'a', modifiers: ['CMD'] })
t('normalize key keeps chars and lowercases modifiers', !!keyEv && keyEv.characters === 'a' && keyEv.modifiers[0] === 'cmd')

// normalizeHelperEvent
const he = wt.normalizeHelperEvent({ t: startedAt + 1234, type: 'click', x: 10, y: 20, button: 'left' }, startedAt, 'h1')
t('helper event time made relative', !!he && he.t === 1234 && he.type === 'click' && he.id === 'h1')
const hk = wt.normalizeHelperEvent({ t: startedAt + 2000, type: 'key', keyCode: 0, key: 'A', characters: 'a', modifiers: [] }, startedAt, 'h2')
t('helper key event maps', !!hk && hk.type === 'key' && hk.characters === 'a')
const hs = wt.normalizeHelperEvent({ t: startedAt + 3000, type: 'secure', active: true }, startedAt, 'h3')
t('helper secure marker maps', !!hs && hs.type === 'secure' && hs.active === true)
const happ = wt.normalizeHelperEvent({ t: startedAt + 4000, type: 'app', app: 'Notes', bundleId: 'com.apple.Notes' }, startedAt, 'h4')
t('helper app event maps', !!happ && happ.type === 'app' && happ.app === 'Notes')
const herr = wt.normalizeHelperEvent({ t: startedAt, type: 'error', code: 'x', message: 'no' }, startedAt, 'h5')
t('helper error maps to error event with message', !!herr && herr.type === 'error' && herr.text === 'no' && herr.code === 'x')

// validateWatchPatch
const vpOk = wt.validateWatchPatch({ title: 'New title', description: 'desc', trim: { startMs: 1000, endMs: 9000 }, hiddenEventIds: ['e3', 'nope'] }, { durationMs: 10000, events: session.events })
t('validate patch ok', vpOk.ok && vpOk.patch.title === 'New title' && vpOk.patch.trim.endMs === 9000)
t('validate patch filters hidden ids to known events', vpOk.patch.hiddenEventIds.join(',') === 'e3')
const vpBadTrim = wt.validateWatchPatch({ trim: { startMs: 9000, endMs: 1000 } }, { durationMs: 10000 })
t('validate patch rejects inverted trim', !vpBadTrim.ok && vpBadTrim.errors.some((e) => /startMs/.test(e)))
const vpOut = wt.validateWatchPatch({ trim: { startMs: -5, endMs: 10000 } }, { durationMs: 10000 })
t('validate patch rejects out of range trim', !vpOut.ok)
const vpBad = wt.validateWatchPatch('nope', { durationMs: 10000 })
t('validate patch rejects non-object', !vpBad.ok)
const vpAdd = wt.validateWatchPatch({ addEvents: [{ id: 'n1', t: 3000, type: 'voice', text: 'note' }], updateEvents: [{ id: 'e10', text: 'edited' }], removeEventIds: ['e11'] }, { durationMs: 10000, events: session.events })
t('validate patch accepts add/update/remove events', vpAdd.ok && vpAdd.patch.addEvents.length === 1 && vpAdd.patch.updateEvents[0].text === 'edited' && vpAdd.patch.removeEventIds[0] === 'e11')

// applyWatchPatch
const applied = wt.applyWatchPatch(session, vpOk.patch)
t('apply patch updates title/trim', applied.title === 'New title' && applied.trim.endMs === 9000)
t('apply patch replaces hidden ids', applied.hiddenEventIds.join(',') === 'e3')
t('apply patch immutably leaves original session', session.title === 'Make a coffee' && session.hiddenEventIds.join(',') === 'ev-hidden')
const appliedEvents = wt.applyWatchPatch(session, vpAdd.patch)
t('apply patch adds/updates/removes events', appliedEvents.events.some((e) => e.id === 'n1') && appliedEvents.events.find((e) => e.id === 'e10').text === 'edited' && !appliedEvents.events.some((e) => e.id === 'e11'))
const appliedHide = wt.applyWatchPatch(session, { updateEvents: [{ id: 'e3', hidden: true }, { id: 'ev-hidden', hidden: false }] })
t('apply updateEvents toggles hidden ids', appliedHide.hiddenEventIds.includes('e3') && !appliedHide.hiddenEventIds.includes('ev-hidden'))

// visibleEvents honors trim + hidden + coalescing
const vis = wt.visibleEvents(session)
t('visibleEvents excludes trimmed/hidden', !vis.some((e) => e.id === 'e1' || e.id === 'ev-hidden' || e.id === 'e14'))
t('visibleEvents includes coalesced typing', vis.some((e) => e.type === 'typing' && e.text === 'Hello'))

// frameAtTime
t('frameAtTime picks preceding frame', wt.frameAtTime(session.frames, 4500).file === 'frame-0003.png')
t('frameAtTime clamps to first frame', wt.frameAtTime(session.frames, -10).file === 'frame-0001.png')

// buildSkillMarkdown
const md = wt.buildSkillMarkdown({ ...session, events: session.events.map((e) => ({ ...e })), frames: session.frames.map((f) => ({ ...f })) })
t('skill markdown has title + description', md.startsWith('# Make a coffee') && md.includes('Demo workflow'))
t('skill markdown includes OCR screen text', md.includes('Recipes') && md.includes('Espresso') && md.includes('Brewing'))
t('skill markdown excludes outside-trim OCR', !md.includes('Home Screen') && !md.includes('Late frame'))
t('skill markdown includes clicks with coordinates', md.includes('Click at (420, 310)'))
t('skill markdown includes coalesced typing text', md.includes('Type: "Hello"'))
t('skill markdown includes shortcut key', md.includes('Press ⌘ S') || md.includes('Press ⌘S') || md.includes('Press ⌘'))
t('skill markdown includes narration', md.includes('Narration: "Now click brew"'))
t('skill markdown excludes hidden event content', !md.includes('Click at (9, 9)'))
t('skill markdown notes secure input', md.includes('secure input'))
t('skill markdown excludes redacted secret characters', !md.includes('secret'))
t('skill markdown includes app context', md.includes('Safari'))
t('skill markdown handles empty session', wt.buildSkillMarkdown({ ...session, frames: [], events: [] }).includes('No readable text or input events'))

// defaults/summary/format
t('defaultSkillName uses title', wt.defaultSkillName({ title: 'My flow', startedAt }) === 'My flow')
t('defaultSkillName falls back to timestamp', wt.defaultSkillName({ title: '', startedAt }).startsWith('Recorded workflow '))
const sum = wt.summarizeSession(session)
t('summarizeSession counts', sum.id === 'wr-1' && sum.frames === 5 && sum.events === session.events.length && sum.trim.endMs === 8500)
t('formatClock', wt.formatClock(61000) === '1:01' && wt.formatClock(0) === '0:00')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(fails ? ('\n' + fails + ' FAILED') : '\nAll watchTimeline tests passed')
process.exit(fails ? 1 : 0)
