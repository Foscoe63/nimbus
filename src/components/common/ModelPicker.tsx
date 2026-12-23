import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronRight, Gauge, RefreshCw, Search, Settings2 } from 'lucide-react'
import { Popover, rectOf, type AnchorRect, type Placement } from './Popover'
import type { Effort } from '../../lib/types'
import { useT } from '../../lib/i18n/useT'

export interface ModelPickerGroup {
  id: string
  label: string
  models: string[]
  /** Shown under the header, e.g. why there is nothing to pick. Clicking it opens provider settings. */
  note?: string
}

export interface CollapsibleModelPickerProps {
  groups: ModelPickerGroup[]
  selectedProviderId: string
  selectedModel: string
  effort: Effort
  effortLabel?: (e: Effort) => string
  onPick(providerId: string, model: string): void
  onEffort(e: Effort): void
  /** Switched-off providers, listed below the groups with a "Turn on" action. */
  offProviders?: { id: string; label: string }[]
  onEnableProvider?(providerId: string): void
  /** Footer: reload models (keeps panel open). Omit to hide. */
  onLoadModels?: () => void
  loading?: boolean
  /** Footer: open provider settings. Omit to hide. */
  onManageProviders?: () => void
  placement?: Placement
  minWidth?: number
  searchPlaceholder?: string
  triggerClassName?: string
  triggerTitle?: string
  triggerContent: ReactNode
  disabled?: boolean
  open?: boolean
  onOpenChange?(o: boolean): void
  /** Called every time the panel opens (e.g. Code picker lazily loads models). */
  onFirstOpen?: () => void
}

const COLLAPSED_KEY = 'nimbus:modelPicker:collapsed'

function loadCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY)
    if (raw) return new Set(JSON.parse(raw) as string[])
  } catch { /* ignore */ }
  return new Set()
}

function saveCollapsed(s: Set<string>): void {
  try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...s])) } catch { /* ignore */ }
}

const EFFORTS: Effort[] = ['low', 'medium', 'high']
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Model picker popover with collapsible provider sections.
 * Section headers toggle (persisted in localStorage); searching expands all groups
 * and filters models. The selected provider/model is always visible.
 */
export function CollapsibleModelPicker(p: CollapsibleModelPickerProps) {
  const t = useT()
  const [internalOpen, setInternalOpen] = useState(false)
  const open = p.open !== undefined ? p.open : internalOpen
  const setOpen = (o: boolean) => {
    if (p.open === undefined) setInternalOpen(o)
    p.onOpenChange?.(o)
    if (o) p.onFirstOpen?.()
  }
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const [anchor, setAnchor] = useState<AnchorRect | null>(null)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed)
  const [effortOpen, setEffortOpen] = useState(false)

  const total = p.groups.reduce((n, g) => n + g.models.length, 0)
  const q = query.trim().toLowerCase()
  const searching = q.length > 0

  useLayoutEffect(() => {
    if (open && triggerRef.current) setAnchor(rectOf(triggerRef.current))
    if (!open) { setQuery(''); setEffortOpen(false) }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (panelRef.current?.contains(t)) return
      if (triggerRef.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (open && total > 6) {
      const t = setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 30)
      return () => clearTimeout(t)
    }
  }, [open, total])

  const toggleGroup = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      saveCollapsed(next)
      return next
    })
  }

  const effLabel = p.effortLabel ?? cap

  const visibleGroups = p.groups.map((g) => {
    const filtered = searching
      ? g.models.filter((m) => m.toLowerCase().includes(q) || g.label.toLowerCase().includes(q))
      : g.models
    return { group: g, models: filtered }
  }).filter((v) => !searching || v.models.length > 0 || v.group.label.toLowerCase().includes(q))
  const offProviders = (p.offProviders || []).filter((o) => !searching || o.label.toLowerCase().includes(q))

  const isCollapsed = (g: ModelPickerGroup) => !searching && collapsed.has(g.id)

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className={p.triggerClassName}
        title={p.triggerTitle}
        disabled={p.disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault()
          if (!open && triggerRef.current) setAnchor(rectOf(triggerRef.current))
          setOpen(!open)
        }}
      >
        {p.triggerContent}
      </button>
      <Popover
        open={open}
        anchorRect={anchor}
        placement={p.placement || 'bottom-end'}
        gap={6}
        className="nb-menu nb-modelpicker"
        style={{ minWidth: p.minWidth || 260, width: 300 }}
        panelRef={panelRef}
        panelProps={{ role: 'menu', tabIndex: -1, 'aria-label': 'Model' }}
      >
        {total > 6 && (
          <div className="nb-menu-search">
            <Search size={15} aria-hidden />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={p.searchPlaceholder || t('common.modelPicker.searchModels')}
              spellCheck={false}
              aria-label={p.searchPlaceholder || t('common.modelPicker.searchModels')}
            />
          </div>
        )}
        <div className="nb-menu-list nb-modelpicker-list">
          {visibleGroups.length === 0 && offProviders.length === 0 && <div className="nb-menu-empty">{t('common.modelPicker.noModelsMatch')}</div>}
          {visibleGroups.map(({ group: g, models }) => {
            const col = isCollapsed(g)
            return (
              <div key={g.id} className="nb-modelpicker-group">
                <button
                  type="button"
                  className="nb-modelpicker-head"
                  aria-expanded={!col}
                  data-provider-head={g.id}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleGroup(g.id)}
                >
                  {col ? <ChevronRight size={14} className="nb-modelpicker-chev" /> : <ChevronDown size={14} className="nb-modelpicker-chev" />}
                  <span className="nb-modelpicker-head-label">{g.label}</span>
                  <span className="nb-modelpicker-count">{models.length}</span>
                </button>
                {!col && (
                  <>
                    {(g.note || models.length === 0) && (
                      <button
                        type="button"
                        className="nb-menu-empty nb-modelpicker-none nb-modelpicker-note"
                        data-provider-note={g.id}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => { p.onManageProviders?.(); setOpen(false) }}
                      >
                        {g.note || t('common.modelPicker.noModelsLoaded')}
                      </button>
                    )}
                    {models.map((m) => {
                      const checked = g.id === p.selectedProviderId && m === p.selectedModel
                      return (
                        <button
                          key={g.id + '::' + m}
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={checked}
                          className={'nb-menu-item nb-modelpicker-item' + (checked ? ' is-checked' : '')}
                          data-model-row={g.id + '::' + m}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => { p.onPick(g.id, m); setOpen(false) }}
                        >
                          <span className="nb-menu-main">
                            <span className="nb-menu-label">{m}</span>
                          </span>
                          {checked && <Check className="nb-menu-check" size={16} aria-hidden />}
                        </button>
                      )
                    })}
                  </>
                )}
              </div>
            )
          })}
          {offProviders.length > 0 && <div className="nb-menu-header">{t('common.modelPicker.turnedOff')}</div>}
          {offProviders.map((o) => (
            <button
              key={o.id}
              type="button"
              role="menuitem"
              className="nb-menu-item nb-modelpicker-item"
              data-provider-enable={o.id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => p.onEnableProvider?.(o.id)}
            >
              <span className="nb-menu-main"><span className="nb-menu-label nb-muted">{o.label}</span></span>
              <span className="nb-menu-badge"><span className="nb-muted">{t('common.modelPicker.turnOn')}</span></span>
            </button>
          ))}
        </div>
        <div className="nb-menu-sep" role="separator" />
        <button
          type="button"
          className="nb-menu-item nb-modelpicker-item"
          aria-expanded={effortOpen}
          data-effort-row="1"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setEffortOpen((v) => !v)}
        >
          <span className="nb-menu-icon"><Gauge size={15} /></span>
          <span className="nb-menu-main"><span className="nb-menu-label">Effort</span></span>
          <span className="nb-menu-badge"><span className="nb-muted">{effLabel(p.effort)}</span></span>
          {effortOpen ? <ChevronDown size={14} className="nb-menu-chev" /> : <ChevronRight size={14} className="nb-menu-chev" />}
        </button>
        {effortOpen && EFFORTS.map((e) => (
          <button
            key={e}
            type="button"
            role="menuitemcheckbox"
            aria-checked={p.effort === e}
            className={'nb-menu-item nb-modelpicker-item is-indent' + (p.effort === e ? ' is-checked' : '')}
            data-effort={e}
            onMouseDown={(e2) => e2.preventDefault()}
            onClick={() => { p.onEffort(e); setOpen(false) }}
          >
            <span className="nb-menu-main"><span className="nb-menu-label">{effLabel(e)}</span></span>
            {p.effort === e && <Check className="nb-menu-check" size={16} aria-hidden />}
          </button>
        ))}
        {p.onLoadModels && (
          <button
            type="button"
            className="nb-menu-item nb-modelpicker-item"
            disabled={p.loading}
            data-load-models="1"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => p.onLoadModels?.()}
          >
            <span className="nb-menu-icon"><RefreshCw size={15} /></span>
            <span className="nb-menu-main"><span className="nb-menu-label">{p.loading ? t('common.modelPicker.loadingModels') : t('common.modelPicker.loadModels')}</span></span>
          </button>
        )}
        {p.onManageProviders && (
          <button
            type="button"
            className="nb-menu-item nb-modelpicker-item"
            data-manage-providers="1"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { p.onManageProviders?.(); setOpen(false) }}
          >
            <span className="nb-menu-icon"><Settings2 size={15} /></span>
            <span className="nb-menu-main"><span className="nb-menu-label">{t('common.modelPicker.manageProviders')}</span></span>
          </button>
        )}
      </Popover>
    </>
  )
}
