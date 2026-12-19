import { useState, type CSSProperties, type ReactNode } from 'react'
import { api } from '../../lib/api'
import { Markdown } from '../../lib/markdown'
import type { ModNode } from '../../lib/types'
import { getT } from '../../lib/i18n'

const MCOLORS: Record<string, string> = { black: '#1b1b1b', red: '#d14343', green: '#16a34a', yellow: '#c58b00', blue: '#3b82f6', magenta: '#b455c4', cyan: '#0e9db5', white: '#f0efec', gray: '#8a8985', grey: '#8a8985', blackBright: '#6b6a65', redBright: '#ef6a6a', greenBright: '#3fd17e', yellowBright: '#e2b73a', blueBright: '#6ea0f7', magentaBright: '#d27ae0', cyanBright: '#4ec6da', whiteBright: '#ffffff', accent: 'var(--c-accent-text)', success: '#16a34a', error: '#d14343', warning: '#c58b00' }
const mcol = (c: any): string => (!c ? '' : MCOLORS[String(c)] || String(c))
const cx = (v: any): string => (typeof v === 'number' ? v * 8 + 'px' : String(v))
const cy = (v: any): string => (typeof v === 'number' ? v * 12 + 'px' : String(v))

export interface ModTreeCtx {
  component: string
  requestId: string
}

function usePress(node: ModNode, ctx: ModTreeCtx, onAfter?: () => void): (extra?: { text?: string; value?: any }) => void {
  return (extra) => {
    if (!node.press) return
    void api.modsPress({ plugin: node.press.plugin, handle: node.press.handle, element: node.props?.key, component: ctx.component, requestId: ctx.requestId, ...(extra?.text !== undefined ? { text: extra.text } : {}), ...(extra?.value !== undefined ? { value: extra.value } : {}) })
      .then(() => onAfter?.())
      .catch(() => onAfter?.())
  }
}

function ModInput({ node, ctx, onAfter }: { node: ModNode; ctx: ModTreeCtx; onAfter?: () => void }) {
  const p = node.props || {}
  const [value, setValue] = useState(String(p.value ?? ''))
  return (
    <input
      className="mx-input"
      placeholder={p.placeholder || p.label || ''}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => { if (node.on?.onInput) void api.modsPress({ plugin: node.press?.plugin || '', handle: node.on.onInput, element: p.key, component: ctx.component, requestId: ctx.requestId, text: value }).then(() => onAfter?.()).catch(() => undefined) }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && node.on?.onSubmit) {
          void api.modsPress({ plugin: node.press?.plugin || '', handle: node.on.onSubmit, element: p.key, component: ctx.component, requestId: ctx.requestId, text: value }).then(() => onAfter?.()).catch(() => undefined)
        }
      }}
    />
  )
}

function ModSelect({ node, ctx, onAfter }: { node: ModNode; ctx: ModTreeCtx; onAfter?: () => void }) {
  const p = node.props || {}
  const [value, setValue] = useState(String(p.value ?? ''))
  return (
    <select
      className="mx-input"
      value={value}
      onChange={(e) => {
        setValue(e.target.value)
        if (node.on?.onSelect) void api.modsPress({ plugin: node.press?.plugin || '', handle: node.on.onSelect, element: p.key, component: ctx.component, requestId: ctx.requestId, value: e.target.value, text: e.target.value }).then(() => onAfter?.()).catch(() => undefined)
      }}
    >
      {(p.options || []).map((o: any, i: number) => {
        const v = o?.value ?? o
        return <option key={i} value={String(v)}>{String(o?.label ?? o?.value ?? o)}</option>
      })}
    </select>
  )
}

/** Paints a mod element tree (Box/Text/Button/Input/Select/Link/Code/Markdown/Svg) as React elements. */
export function ModTree({ node, ctx, onAfter }: { node: ModNode | string | null | undefined; ctx: ModTreeCtx; onAfter?: () => void }): ReactNode {
  if (node === null || node === undefined) return null
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return <>{node.map((n, i) => <ModTree key={i} node={n as any} ctx={ctx} onAfter={onAfter} />)}</>
  const n = node as ModNode
  const p = n.props || {}
  const kids = (n.children || []).map((c, i) => <ModTree key={i} node={c} ctx={ctx} onAfter={onAfter} />)
  const press = usePress(n, ctx, onAfter)
  switch (n.type) {
    case 'engine':
      return null
    case 'Box': {
      const st: CSSProperties = {}
      st.display = p.display === 'none' ? 'none' : 'flex'
      st.flexDirection = p.flexDirection || 'row'
      for (const k of ['flexGrow', 'flexShrink', 'flexWrap', 'alignItems', 'alignSelf', 'justifyContent'] as const) if (p[k] !== undefined) (st as any)[k] = p[k] === 'flex-start' || p[k] === 'flex-end' ? p[k] : p[k]
      if (p.gap !== undefined) st.gap = cx(p.gap)
      if (p.columnGap !== undefined) st.columnGap = cx(p.columnGap)
      if (p.rowGap !== undefined) st.rowGap = cy(p.rowGap)
      for (const base of ['padding', 'margin'] as const) {
        if (p[base] !== undefined) (st as any)[base] = cy(p[base]) + ' ' + cx(p[base])
        if (p[base + 'X'] !== undefined) { (st as any)[base + 'Left'] = cx(p[base + 'X']); (st as any)[base + 'Right'] = cx(p[base + 'X']) }
        if (p[base + 'Y'] !== undefined) { (st as any)[base + 'Top'] = cy(p[base + 'Y']); (st as any)[base + 'Bottom'] = cy(p[base + 'Y']) }
        for (const [side, f] of [['Top', cy], ['Bottom', cy], ['Left', cx], ['Right', cx]] as const) if (p[base + side] !== undefined) (st as any)[base + side] = f(p[base + side])
      }
      if (p.width !== undefined) st.width = cx(p.width)
      if (p.height !== undefined) st.height = cy(p.height)
      if (p.minWidth !== undefined) st.minWidth = cx(p.minWidth)
      if (p.minHeight !== undefined) st.minHeight = cy(p.minHeight)
      if (p.borderStyle) { const c = mcol(p.borderColor) || 'var(--c-border-strong)'; st.border = `1px solid ${p.borderDimColor ? `color-mix(in srgb, ${c} 45%, transparent)` : c}`; st.borderRadius = p.borderStyle === 'round' ? '8px' : '3px' }
      if (p.backgroundColor) st.background = mcol(p.backgroundColor)
      if (p.overflow === 'hidden') st.overflow = 'hidden'
      return <div className="mx-box" style={st}>{kids}</div>
    }
    case 'Text': {
      const st: CSSProperties = {}
      if (p.color) st.color = mcol(p.color)
      if (p.backgroundColor) st.background = mcol(p.backgroundColor)
      if (p.bold || p.weight === 'bold') st.fontWeight = 700
      else if (p.weight === 'semibold') st.fontWeight = 600
      else if (p.weight === 'medium') st.fontWeight = 500
      if (p.dimColor) st.opacity = 0.62
      if (p.italic) st.fontStyle = 'italic'
      const dec = [p.underline && 'underline', p.strikethrough && 'line-through'].filter(Boolean).join(' ')
      if (dec) st.textDecoration = dec
      if (p.mono) st.fontFamily = 'var(--font-mono)'
      if (p.tabular) st.fontVariantNumeric = 'tabular-nums'
      if (p.size === 'caption' || p.size === 'footnote') st.fontSize = 11.5
      else if (p.size === 'heading') st.fontSize = 16
      else if (p.size === 'title') st.fontSize = 20
      if (p.inverse) { st.background = 'var(--c-text)'; st.color = 'var(--c-bg)' }
      if ((p.wrap && String(p.wrap).startsWith('truncate')) || p.wrap === 'end' || p.wrap === 'middle') { st.whiteSpace = 'nowrap'; st.overflow = 'hidden'; st.textOverflow = 'ellipsis'; st.minWidth = 0 }
      return <span className="mx-text" style={st}>{kids}</span>
    }
    case 'Button': {
      const st: CSSProperties = {}
      if (p.dimColor) st.opacity = 0.62
      return (
        <button
          type="button"
          className={'mx-btn' + (p.variant === 'primary' ? ' is-primary' : '') + (p.plain ? ' is-plain' : '') + (p.role === 'dismiss' ? ' is-dismiss' : '')}
          style={st}
          title={p.hotkey ? getT()('mods.tree.shortcut', { hotkey: String(p.hotkey) }) : undefined}
          onClick={(e) => { e.stopPropagation(); press() }}
        >
          {p.label !== undefined ? String(p.label) : kids}
        </button>
      )
    }
    case 'Svg':
      return <img className="mx-svg" alt={p.alt || ''} src={'data:image/svg+xml;utf8,' + encodeURIComponent(p.source || '')} width={p.width || undefined} />
    case 'Link':
      return (
        <a href="#" onClick={(e) => { e.preventDefault(); if (/^https?:/.test(p.url || p.href || '')) void api.openExternal(p.url || p.href) }}>
          {p.label ? String(p.label) : kids}
        </a>
      )
    case 'Code':
      return <pre className="mx-code">{p.code ?? p.text ?? (n.children || []).filter((k) => typeof k === 'string').join('')}</pre>
    case 'Markdown':
      return <div className="mx-md"><Markdown content={String(p.text ?? p.markdown ?? (n.children || []).filter((k) => typeof k === 'string').join(''))} /></div>
    case 'Input':
      return <ModInput node={n} ctx={ctx} onAfter={onAfter} />
    case 'Select':
      return <ModSelect node={n} ctx={ctx} onAfter={onAfter} />
    default:
      return <div>{kids}</div>
  }
}

export function isEmptyModTree(t: any): boolean {
  return t === null || t === undefined || (t && t.type === 'engine') || (Array.isArray(t) && !t.length)
}