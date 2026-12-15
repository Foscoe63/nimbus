import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronDown, ChevronRight, Eraser, Keyboard, Pencil, RotateCcw, TriangleAlert } from 'lucide-react'
import { Button, IconButton, Kbd, Row, SearchInput, Toggle, formatAccelerator, parseAcceleratorFromEvent, useEscape } from '../../common'
import { SHORTCUTS, SHORTCUT_BY_ID, accelFor, type ShortcutDef } from '../../../../shared/shortcuts'
import { Notice, type PageCtx } from '../kit'

const GROUPS: ShortcutDef['group'][] = ['General', 'Navigation', 'Panes', 'Sessions', 'Editing', 'Window', 'Help']
const MODS = new Set(['commandorcontrol', 'cmdorctrl', 'command', 'cmd', 'control', 'ctrl', 'alt', 'option', 'shift', 'super', 'meta'])

/** Canonical form for comparing two accelerators. */
function canon(a: string): string {
  if (!a) return ''
  const toks = a.endsWith('++') ? [...a.slice(0, -2).split('+'), 'plus'] : a.split('+')
  const mods = new Set<string>()
  let key = ''
  for (const t of toks) {
    const l = t.toLowerCase()
    if (!l) continue
    if (MODS.has(l)) mods.add(l === 'cmdorctrl' || l === 'command' || l === 'cmd' ? 'commandorcontrol' : l === 'ctrl' ? 'control' : l === 'option' ? 'alt' : l === 'meta' ? 'super' : l)
    else key = l
  }
  return [...['commandorcontrol', 'control', 'alt', 'shift', 'super'].filter((m) => mods.has(m)), key].join('+')
}

const hasModifier = (a: string) => /(commandorcontrol|control|alt|shift|super)\+/i.test(a)
const isFnKey = (a: string) => /(^|\+)F([1-9]|1\d|2[0-4])$/i.test(a)

export function ShortcutsPage({ ctx }: { ctx: PageCtx }) {
  const overrides = ctx.config.desktop.shortcuts
  const [q, setQ] = useState('')
  const [changedOnly, setChangedOnly] = useState(false)
  const [allOpen, setAllOpen] = useState(true)
  const [recId, setRecId] = useState<string | null>(null)
  const [warn, setWarn] = useState<{ id: string; msg: string } | null>(null)
  const [conflict, setConflict] = useState<{ id: string; accel: string; others: ShortcutDef[] } | null>(null)
  const ovr = useRef(overrides)
  ovr.current = overrides

  const effective = (id: string) => accelFor(id, overrides)
  const isChanged = (d: ShortcutDef) => Object.prototype.hasOwnProperty.call(overrides, d.id) && canon(overrides[d.id]) !== canon(d.accelerator)

  const store = (changes: Record<string, string>) => {
    const next = { ...ovr.current }
    for (const [id, accel] of Object.entries(changes)) {
      const def = SHORTCUT_BY_ID[id]
      if (def && canon(accel) === canon(def.accelerator)) delete next[id]
      else next[id] = accel
    }
    ctx.patch('desktop.shortcuts', next)
  }

  const stop = () => { setRecId(null); setWarn(null) }
  useEscape(recId !== null, stop) // Esc cancels recording instead of closing Settings

  useEffect(() => {
    if (!recId) return
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return // handled by useEscape
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Backspace' || e.key === 'Delete') { store({ [recId]: '' }); stop(); return }
      const accel = parseAcceleratorFromEvent(e)
      if (!accel) return // only modifiers so far
      if (!hasModifier(accel) && !isFnKey(accel) && recId !== 'stop-response') {
        setWarn({ id: recId, msg: 'Include at least one modifier key (⌘, ⌃, ⌥ or ⇧), or use a function key.' })
        return
      }
      const others = SHORTCUTS.filter((d) => d.id !== recId && canon(accelFor(d.id, ovr.current)) === canon(accel))
      if (others.length) { setConflict({ id: recId, accel, others }); setRecId(null); setWarn(null); return }
      store({ [recId]: accel })
      stop()
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recId])

  const match = (d: ShortcutDef) => {
    if (changedOnly && !isChanged(d)) return false
    const t = q.trim().toLowerCase()
    if (!t) return true
    return (d.label + ' ' + d.group + ' ' + formatAccelerator(effective(d.id))).toLowerCase().includes(t)
  }

  const rowFor = (d: ShortcutDef) => {
    const accel = effective(d.id)
    const rec = recId === d.id
    const changed = isChanged(d)
    return (
      <div key={d.id} className="st-sc-row">
        <Row
          title={d.label}
          control={
            <div className="st-sc-ctl">
              {rec ? (
                <span className="st-sc-rec" aria-live="polite">Press new shortcut… <span className="st-faint">Esc cancel · ⌫ clear</span></span>
              ) : accel ? (
                <Kbd accelerator={accel} />
              ) : (
                <span className="st-faint">Not set</span>
              )}
              {changed && !rec && <IconButton label="Reset to default" icon={<RotateCcw size={14} />} onClick={() => store({ [d.id]: d.accelerator })} />}
              {accel && !rec && <IconButton className="st-sc-aux" label="Clear shortcut" icon={<Eraser size={14} />} onClick={() => store({ [d.id]: '' })} />}
              <IconButton label={rec ? 'Stop recording' : 'Record a new shortcut'} icon={<Pencil size={14} />} active={rec} onClick={() => { setConflict(null); setWarn(null); setRecId(rec ? null : d.id) }} />
            </div>
          }
        />
        {warn?.id === d.id && <Notice tone="warn" icon={<TriangleAlert size={16} />}>{warn.msg}</Notice>}
        {conflict?.id === d.id && (
          <Notice
            tone="warn"
            icon={<TriangleAlert size={16} />}
            actions={
              <>
                <Button size="sm" variant="primary" onClick={() => {
                  const ch: Record<string, string> = { [d.id]: conflict.accel }
                  for (const o of conflict.others) ch[o.id] = ''
                  store(ch)
                  setConflict(null)
                }}>Replace</Button>
                <Button size="sm" onClick={() => setConflict(null)}>Cancel</Button>
              </>
            }
          >
            <Kbd accelerator={conflict.accel} /> is already used by {conflict.others.map((o) => '“' + o.label + '”').join(', ')}. Replacing it will clear that shortcut.
          </Notice>
        )}
      </div>
    )
  }

  const recommended = useMemo(() => SHORTCUTS.filter((d) => d.recommended), [])
  const anyChanged = SHORTCUTS.some(isChanged)
  const showEnter = !q.trim() || 'enter starts a new line send message'.includes(q.trim().toLowerCase())
  const recRows = recommended.filter(match)
  const groups = GROUPS.map((g) => ({ g, items: SHORTCUTS.filter((d) => d.group === g && match(d)) })).filter((x) => x.items.length)
  const nothing = !recRows.length && !groups.length && !(showEnter && !changedOnly)

  return (
    <>
      <div className="st-crumb">
        <IconButton label="Back to Desktop app" icon={<ArrowLeft size={16} />} onClick={() => ctx.goto('desktop')} />
        <button type="button" className="st-crumb-link" onClick={() => ctx.goto('desktop')}>Desktop app</button>
        <span className="st-crumb-sep">/</span>
        <span className="st-crumb-cur">Keyboard shortcuts</span>
      </div>

      <div className="st-sc-bar">
        <SearchInput variant="outlined" value={q} onChange={setQ} placeholder="Search shortcuts" data-autofocus />
        <button type="button" className={'st-chip' + (changedOnly ? ' is-on' : '')} aria-pressed={changedOnly} onClick={() => setChangedOnly((v) => !v)}>
          <Keyboard size={15} /> Changed
        </button>
        {anyChanged && <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={() => { ctx.patch('desktop.shortcuts', {}); stop() }}>Reset all</Button>}
      </div>

      {(recRows.length > 0 || (showEnter && !changedOnly)) && (
        <section className="nb-section">
          <div className="nb-section-head"><h3 className="nb-section-title">Recommended</h3></div>
          <div className="nb-section-rows">
            {showEnter && !changedOnly && (
              <Row
                title="Enter starts a new line"
                description={<>Send with <Kbd accelerator="CommandOrControl+Enter" /> instead.</>}
                control={<Toggle checked={!ctx.config.desktop.enterSendsMessage} label="Enter starts a new line" onChange={(v) => ctx.patch('desktop.enterSendsMessage', !v)} />}
              />
            )}
            {recRows.map(rowFor)}
          </div>
        </section>
      )}

      {groups.length > 0 && (
        <section className="nb-section">
          <button type="button" className="st-fold" aria-expanded={allOpen} onClick={() => setAllOpen((v) => !v)}>
            {allOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />} All shortcuts
          </button>
          {allOpen && groups.map(({ g, items }) => (
            <div key={g} className="st-sc-group">
              <h3 className="nb-section-title">{g}</h3>
              <div className="nb-section-rows">{items.map(rowFor)}</div>
            </div>
          ))}
        </section>
      )}

      {nothing && <div className="st-hint st-center">{changedOnly ? 'You haven’t changed any shortcuts.' : 'No shortcuts match “' + q + '”.'}</div>}
    </>
  )
}
