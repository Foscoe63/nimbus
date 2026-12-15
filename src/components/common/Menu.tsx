import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent as RKeyboardEvent, type MouseEvent as RMouseEvent, type ReactNode, type RefCallback
} from 'react'
import { Check, ChevronRight, Search } from 'lucide-react'
import { Popover, pointRect, rectOf, type AnchorRect, type Placement } from './Popover'
import { useEscape } from './hooks'
import { formatAccelerator } from './format'

export interface MenuItem {
  id: string
  label?: string
  icon?: ReactNode
  /** Accelerator ('CommandOrControl+U') or ready-made glyphs ('⌘U'). */
  shortcut?: string
  /** true → blue ✓ at the right edge (single/multi-select menus). */
  checked?: boolean
  disabled?: boolean
  danger?: boolean
  onSelect?: () => void
  submenu?: MenuItem[]
  badge?: ReactNode
  /** 'item' (default) | 'separator' | 'header' (small muted section label) | 'custom' (uses render). */
  type?: 'item' | 'separator' | 'header' | 'custom'
  render?: () => ReactNode
  /** Second line, muted. */
  description?: string
  /** Keep the menu open after selecting (toggles). */
  keepOpen?: boolean
  /** Not removed by the search filter (e.g. "New project", "Add folder"). */
  alwaysShow?: boolean
}

export type MenuCloseReason = 'select' | 'escape' | 'outside' | 'tab'

export interface MenuSurfaceProps {
  open: boolean
  anchorRect: AnchorRect | null
  onClose: (reason?: MenuCloseReason) => void
  items: MenuItem[]
  placement?: Placement
  gap?: number
  /** Show a "Search…" field at the top that filters items by label/description. */
  searchable?: boolean
  searchPlaceholder?: string
  /** Shown when the search matches nothing (or items is empty). */
  emptyText?: string
  width?: number | string
  minWidth?: number
  matchAnchorWidth?: boolean
  className?: string
  /** Element that opened the menu; clicks on it are not treated as "outside". */
  anchorEl?: HTMLElement | null
  /** Text of the optional first line (menu title like "Permission mode"). */
  title?: string
}

const kind = (i: MenuItem): NonNullable<MenuItem['type']> => i.type ?? 'item'
const isSelectable = (i: MenuItem): boolean => kind(i) === 'item' && !i.disabled

function fmtShortcut(s: string): string {
  return /(commandorcontrol|cmdorctrl|command|control|ctrl|alt|shift|super)/i.test(s) || /^[A-Za-z]+\+/.test(s) ? formatAccelerator(s) : s
}

interface PanelProps {
  items: MenuItem[]
  anchorRect: AnchorRect
  placement: Placement
  gap: number
  depth: number
  rootId: string
  searchable?: boolean
  searchPlaceholder: string
  emptyText?: string
  width?: number | string
  minWidth?: number
  matchAnchorWidth?: boolean
  className?: string
  title?: string
  focusOnOpen: boolean
  closeAll: (r: MenuCloseReason) => void
  closeSelf: () => void
  onPanelEnter?: () => void
}

function MenuPanel(p: PanelProps) {
  const { items, depth, rootId, closeAll } = p
  const panelRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [sub, setSub] = useState<{ id: string; rect: AnchorRect; kb: boolean } | null>(null)
  const subTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEscape(true, depth > 0 ? p.closeSelf : () => closeAll('escape'))

  const q = query.trim().toLowerCase()
  const { visible, noMatch } = useMemo(() => {
    if (!q) return { visible: items, noMatch: false }
    const out: MenuItem[] = []
    let matches = 0
    for (const i of items) {
      const k = kind(i)
      if (k === 'item') {
        const hit = ((i.label || '') + ' ' + (i.description || '')).toLowerCase().includes(q)
        if (hit) { out.push(i); matches++ } else if (i.alwaysShow) out.push(i)
      } else if (k === 'custom' && i.alwaysShow) out.push(i)
    }
    return { visible: out, noMatch: matches === 0 }
  }, [items, q])
  const selectable = useMemo(() => visible.filter(isSelectable), [visible])

  // initial / reset highlight
  useEffect(() => {
    if (p.searchable) setActiveId(selectable[0]?.id ?? null)
    else if (!selectable.some((i) => i.id === activeId)) setActiveId(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, p.searchable])

  useLayoutEffect(() => {
    if (!p.focusOnOpen) return
    ;(searchRef.current || panelRef.current)?.focus({ preventScroll: true })
  }, [p.focusOnOpen])

  useEffect(() => () => { if (subTimer.current) clearTimeout(subTimer.current) }, [])

  const scrollTo = (id: string): void => {
    const el = panelRef.current?.querySelector<HTMLElement>('[data-mid="' + CSS.escape(id) + '"]')
    el?.scrollIntoView({ block: 'nearest' })
  }
  const move = (dir: 1 | -1 | 'first' | 'last'): void => {
    if (!selectable.length) return
    const idx = selectable.findIndex((i) => i.id === activeId)
    let n: number
    if (dir === 'first') n = 0
    else if (dir === 'last') n = selectable.length - 1
    else if (idx < 0) n = dir === 1 ? 0 : selectable.length - 1
    else n = (idx + dir + selectable.length) % selectable.length
    const id = selectable[n].id
    setActiveId(id)
    setSub(null)
    scrollTo(id)
  }
  const openSub = (item: MenuItem, el: Element | null, kb: boolean): void => {
    const rect = rectOf(el)
    if (rect && item.submenu?.length) setSub({ id: item.id, rect, kb })
  }
  const rowEl = (id: string): Element | null => panelRef.current?.querySelector('[data-mid="' + CSS.escape(id) + '"]') ?? null

  const activate = (item: MenuItem, kb = false): void => {
    if (item.disabled) return
    if (item.submenu?.length) { openSub(item, rowEl(item.id), kb); return }
    item.onSelect?.()
    if (!item.keepOpen) closeAll('select')
  }

  const onKeyDown = (e: RKeyboardEvent<HTMLDivElement>): void => {
    const inInput = e.target instanceof HTMLInputElement
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(1); break
      case 'ArrowUp': e.preventDefault(); move(-1); break
      case 'Home': if (!inInput) { e.preventDefault(); move('first') } break
      case 'End': if (!inInput) { e.preventDefault(); move('last') } break
      case 'Enter': {
        if (e.target !== panelRef.current && !inInput) return
        const it = selectable.find((i) => i.id === activeId)
        if (it) { e.preventDefault(); activate(it, true) }
        break
      }
      case 'ArrowRight': {
        if (inInput && query) return
        const it = selectable.find((i) => i.id === activeId)
        if (it?.submenu?.length) { e.preventDefault(); openSub(it, rowEl(it.id), true) }
        break
      }
      case 'ArrowLeft':
        if (inInput && query) return
        if (depth > 0) { e.preventDefault(); e.stopPropagation(); p.closeSelf() }
        else if (sub) { e.preventDefault(); setSub(null) }
        break
      case 'Tab': e.preventDefault(); closeAll('tab'); break
    }
  }

  const hoverRow = (item: MenuItem, e: RMouseEvent<HTMLElement>): void => {
    if (!isSelectable(item)) return
    setActiveId(item.id)
    if (subTimer.current) clearTimeout(subTimer.current)
    const el = e.currentTarget
    if (item.submenu?.length) {
      if (sub?.id !== item.id) subTimer.current = setTimeout(() => openSub(item, el, false), 90)
    } else if (sub) {
      subTimer.current = setTimeout(() => setSub(null), 220)
    }
  }

  const subItem = sub ? items.find((i) => i.id === sub.id) : undefined

  return (
    <>
      <Popover
        open
        anchorRect={p.anchorRect}
        placement={p.placement}
        gap={p.gap}
        matchAnchorWidth={p.matchAnchorWidth}
        className={'nb-menu ' + (p.className || '')}
        style={{ width: p.width, minWidth: p.minWidth }}
        panelRef={panelRef}
        panelProps={{ role: 'menu', tabIndex: -1, 'data-nb-menu-root': rootId, onKeyDown, onMouseEnter: p.onPanelEnter }}
      >
        {p.title && <div className="nb-menu-header nb-menu-title">{p.title}</div>}
        {p.searchable && (
          <div className="nb-menu-search">
            <Search size={15} aria-hidden />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={p.searchPlaceholder}
              spellCheck={false}
              aria-label={p.searchPlaceholder}
            />
          </div>
        )}
        <div className="nb-menu-list">
          {visible.map((item, n) => {
            const k = kind(item)
            if (k === 'separator') return <div key={item.id} className="nb-menu-sep" role="separator" />
            if (k === 'header') return <div key={item.id} className="nb-menu-header">{item.label}</div>
            if (k === 'custom') return <div key={item.id} className="nb-menu-custom">{item.render?.()}</div>
            const hasSub = !!item.submenu?.length
            return (
              <div
                key={item.id + ':' + n}
                data-mid={item.id}
                role={item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                aria-checked={item.checked !== undefined ? item.checked : undefined}
                aria-disabled={item.disabled || undefined}
                aria-haspopup={hasSub || undefined}
                aria-expanded={hasSub ? sub?.id === item.id : undefined}
                className={
                  'nb-menu-item' +
                  (activeId === item.id ? ' is-active' : '') +
                  (item.danger ? ' is-danger' : '') +
                  (item.disabled ? ' is-disabled' : '') +
                  (item.description ? ' has-desc' : '')
                }
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={(e) => hoverRow(item, e)}
                onClick={() => activate(item)}
              >
                {item.icon != null && <span className="nb-menu-icon">{item.icon}</span>}
                <span className="nb-menu-main">
                  <span className="nb-menu-label">{item.label}</span>
                  {item.description && <span className="nb-menu-desc">{item.description}</span>}
                </span>
                {item.badge != null && <span className="nb-menu-badge">{item.badge}</span>}
                {item.shortcut && <span className="nb-menu-shortcut">{fmtShortcut(item.shortcut)}</span>}
                {item.checked && <Check className="nb-menu-check" size={16} aria-hidden />}
                {hasSub && <ChevronRight className="nb-menu-chev" size={14} aria-hidden />}
              </div>
            )
          })}
          {p.searchable && noMatch && p.emptyText && <div className="nb-menu-empty">{p.emptyText}</div>}
          {!p.searchable && !visible.length && p.emptyText && <div className="nb-menu-empty">{p.emptyText}</div>}
        </div>
      </Popover>
      {sub && subItem?.submenu && (
        <MenuPanel
          items={subItem.submenu}
          anchorRect={sub.rect}
          placement="right-start"
          gap={2}
          depth={depth + 1}
          rootId={rootId}
          searchPlaceholder="Search…"
          focusOnOpen={sub.kb}
          closeAll={closeAll}
          onPanelEnter={() => { if (subTimer.current) clearTimeout(subTimer.current) }}
          closeSelf={() => { setSub(null); panelRef.current?.focus({ preventScroll: true }) }}
          className={p.className}
          minWidth={180}
        />
      )}
    </>
  )
}

/** Controlled floating menu at an anchor rect. Use `rectOf(el)` or `pointRect(x, y)` for anchorRect. */
export function MenuSurface(props: MenuSurfaceProps) {
  const { open, anchorRect, onClose, anchorEl } = props
  const rootId = useId()
  const close = useRef(onClose)
  close.current = onClose
  const anchor = useRef(anchorEl)
  anchor.current = anchorEl

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent | TouchEvent): void => {
      const t = e.target as Element | null
      if (!t) return
      if (t.closest && t.closest('[data-nb-menu-root="' + CSS.escape(rootId) + '"]')) return
      if (anchor.current && anchor.current.contains(t)) return
      close.current('outside')
    }
    const onResize = (): void => close.current('outside')
    const onCtx = (e: MouseEvent): void => {
      const t = e.target as Element | null
      if (t && t.closest && t.closest('[data-nb-menu-root="' + CSS.escape(rootId) + '"]')) e.preventDefault()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('touchstart', onDown, true)
    document.addEventListener('contextmenu', onCtx, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('blur', onResize)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('touchstart', onDown, true)
      document.removeEventListener('contextmenu', onCtx, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', onResize)
    }
  }, [open, rootId])

  if (!open || !anchorRect) return null
  return (
    <MenuPanel
      items={props.items}
      anchorRect={anchorRect}
      placement={props.placement ?? 'bottom-start'}
      gap={props.gap ?? 6}
      depth={0}
      rootId={rootId}
      searchable={props.searchable}
      searchPlaceholder={props.searchPlaceholder ?? 'Search…'}
      emptyText={props.emptyText}
      width={props.width}
      minWidth={props.minWidth ?? 200}
      matchAnchorWidth={props.matchAnchorWidth}
      className={props.className}
      title={props.title}
      focusOnOpen
      closeAll={(r) => close.current(r)}
      closeSelf={() => close.current('escape')}
    />
  )
}

export interface MenuTriggerProps {
  ref: RefCallback<HTMLElement>
  onClick: (e: RMouseEvent<HTMLElement>) => void
  onKeyDown: (e: RKeyboardEvent<HTMLElement>) => void
  'aria-haspopup': 'menu'
  'aria-expanded': boolean
  'data-open'?: ''
}

export interface MenuProps extends Omit<MenuSurfaceProps, 'open' | 'anchorRect' | 'onClose' | 'anchorEl'> {
  /** Render the opener; spread the given props onto a single focusable element. */
  trigger: (props: MenuTriggerProps) => ReactNode
  /** Optional controlled open state. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
}

/** Trigger + anchored menu. `<Menu trigger={(p) => <Button {...p}>Open</Button>} items={[...]} />` */
export function Menu({ trigger, open: openProp, onOpenChange, disabled, ...surface }: MenuProps) {
  const [inner, setInner] = useState(false)
  const open = openProp ?? inner
  const el = useRef<HTMLElement | null>(null)
  const [rect, setRect] = useState<AnchorRect | null>(null)
  const set = useCallback((v: boolean) => { setInner(v); onOpenChange?.(v) }, [onOpenChange])

  useLayoutEffect(() => { if (open) setRect(rectOf(el.current)) }, [open])

  const tp: MenuTriggerProps = {
    ref: (n) => { el.current = n },
    onClick: (e) => { if (disabled) return; e.stopPropagation?.(); set(!open) },
    onKeyDown: (e) => { if (!disabled && !open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); set(true) } },
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    ...(open ? { 'data-open': '' as const } : {})
  }
  return (
    <>
      {trigger(tp)}
      <MenuSurface
        {...surface}
        open={open && !disabled}
        anchorRect={rect}
        anchorEl={el.current}
        onClose={(reason) => {
          set(false)
          if (reason === 'select' || reason === 'escape' || reason === 'tab') el.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}

export interface ContextMenuState { x: number; y: number }

/** Hook form: spread `onContextMenu` on any element and render `element` once. */
export function useContextMenu(items: MenuItem[] | (() => MenuItem[]), opts: Partial<MenuSurfaceProps> = {}) {
  const [at, setAt] = useState<(ContextMenuState & { items: MenuItem[] }) | null>(null)
  const onContextMenu = useCallback((e: RMouseEvent<HTMLElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    setAt({ x: e.clientX, y: e.clientY, items: typeof items === 'function' ? items() : items })
  }, [items])
  const element = at ? (
    <MenuSurface
      {...opts}
      open
      items={at.items}
      anchorRect={pointRect(at.x, at.y)}
      placement="bottom-start"
      gap={2}
      onClose={() => setAt(null)}
    />
  ) : null
  return { onContextMenu, element, close: () => setAt(null) }
}

export interface ContextMenuProps {
  items: MenuItem[] | (() => MenuItem[])
  children: ReactNode
  disabled?: boolean
  className?: string
}

/** Wrap content; right-click opens the menu at the pointer. Uses `display: contents` so layout is unaffected. */
export function ContextMenu({ items, children, disabled, className }: ContextMenuProps) {
  const { onContextMenu, element } = useContextMenu(items)
  return (
    <div className={'nb-ctx ' + (className || '')} onContextMenu={disabled ? undefined : onContextMenu}>
      {children}
      {element}
    </div>
  )
}

