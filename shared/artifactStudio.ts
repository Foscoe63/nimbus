// Artifact Studio model + HTML renderers (pure: shared by renderer, main export and tests).
// Editors keep a slides.json / design.json sidecar next to index.html and regenerate a
// self-contained index.html from it so previews, Browser pane and exports stay in sync.

/* ---------------------------------- slides ---------------------------------- */

export type SlideLayout = 'title' | 'bullets' | 'image' | 'blank' | 'two-column' | 'quote' | 'section'

export interface SlideLayoutMeta { value: SlideLayout; label: string; hint: string }

export const SLIDE_LAYOUTS: SlideLayoutMeta[] = [
  { value: 'title', label: 'Title', hint: 'Large headline with a short lede' },
  { value: 'bullets', label: 'Bullets', hint: 'Heading with a bulleted list' },
  { value: 'two-column', label: 'Two column', hint: 'Left column text beside a right column list' },
  { value: 'quote', label: 'Quote', hint: 'Pull quote with an attribution' },
  { value: 'section', label: 'Section', hint: 'Numbered section break' },
  { value: 'image', label: 'Image', hint: 'Full-width figure with a caption' },
  { value: 'blank', label: 'Blank', hint: 'Open canvas with just a title' }
]

const SLIDE_LAYOUT_VALUES: SlideLayout[] = SLIDE_LAYOUTS.map((l) => l.value)

export function slideLayoutLabel(layout: SlideLayout): string {
  return (SLIDE_LAYOUTS.find((l) => l.value === layout) || SLIDE_LAYOUTS[SLIDE_LAYOUTS.length - 1]).label
}

export interface SlideItem {
  id: string
  layout: SlideLayout
  kicker: string
  title: string
  body: string
  bullets: string[]
  notes: string
  image?: string
  caption?: string
}

export type SlidesFontKey = 'sans' | 'serif' | 'grotesk' | 'rounded' | 'mono'

/** Self-contained font stacks (no network fonts) so exported decks render offline. */
export const SLIDES_FONTS: Record<SlidesFontKey, { label: string; stack: string }> = {
  sans: { label: 'System sans', stack: "-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" },
  serif: { label: 'Editorial serif', stack: "'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif" },
  grotesk: { label: 'Grotesk', stack: "'Avenir Next','Helvetica Neue',Arial,sans-serif" },
  rounded: { label: 'Rounded', stack: "ui-rounded,'SF Pro Rounded','Avenir Next',sans-serif" },
  mono: { label: 'Mono', stack: "ui-monospace,'SF Mono',Menlo,monospace" }
}

const FONT_KEYS: SlidesFontKey[] = ['sans', 'serif', 'grotesk', 'rounded', 'mono']

export interface SlidesTheme { bg: string; fg: string; accent: string; muted: string; fontHead: SlidesFontKey; fontBody: SlidesFontKey }
export interface SlidesDoc { version: 1; theme: SlidesTheme; slides: SlideItem[] }

export const DEFAULT_SLIDES_THEME: SlidesTheme = {
  bg: '#111111', fg: '#f5f2ec', accent: '#007ecf', muted: '#a39d91', fontHead: 'sans', fontBody: 'sans'
}

export interface SlidesPreset { id: string; label: string; theme: SlidesTheme }

export const SLIDES_PRESETS: SlidesPreset[] = [
  { id: 'midnight', label: 'Midnight', theme: { ...DEFAULT_SLIDES_THEME } },
  { id: 'ivory', label: 'Ivory', theme: { bg: '#f7f3ea', fg: '#1d1b17', accent: '#c2410c', muted: '#6b6357', fontHead: 'serif', fontBody: 'sans' } },
  { id: 'forest', label: 'Forest', theme: { bg: '#0f1f18', fg: '#eef5ee', accent: '#6ee7a8', muted: '#8fa899', fontHead: 'grotesk', fontBody: 'sans' } },
  { id: 'cobalt', label: 'Cobalt', theme: { bg: '#0b1736', fg: '#f1f4ff', accent: '#7aa2ff', muted: '#94a0c4', fontHead: 'grotesk', fontBody: 'grotesk' } },
  { id: 'ember', label: 'Ember', theme: { bg: '#1a0f0c', fg: '#fbeee2', accent: '#ff7a45', muted: '#bfa08f', fontHead: 'rounded', fontBody: 'sans' } },
  { id: 'blueprint', label: 'Blueprint', theme: { bg: '#0b1e2d', fg: '#e6f3fb', accent: '#5ec8ff', muted: '#8ba7bb', fontHead: 'mono', fontBody: 'sans' } }
]

/** Matching preset id for a theme, or 'custom' when the user has mixed their own. */
export function findSlidesPreset(theme: SlidesTheme): string {
  const hit = SLIDES_PRESETS.find((p) =>
    p.theme.bg.toLowerCase() === String(theme.bg || '').toLowerCase() &&
    p.theme.fg.toLowerCase() === String(theme.fg || '').toLowerCase() &&
    p.theme.accent.toLowerCase() === String(theme.accent || '').toLowerCase() &&
    p.theme.muted.toLowerCase() === String(theme.muted || '').toLowerCase() &&
    p.theme.fontHead === theme.fontHead && p.theme.fontBody === theme.fontBody)
  return hit ? hit.id : 'custom'
}

export function defaultSlidesDoc(title: string): SlidesDoc {
  return {
    version: 1,
    theme: { ...DEFAULT_SLIDES_THEME },
    slides: [
      { id: studioId('s'), layout: 'title', kicker: 'Nimbus presentation', title: title || 'Your title here', body: 'One clear sentence about what this deck covers.', bullets: [], notes: '' },
      { id: studioId('s'), layout: 'bullets', kicker: '', title: 'Key points', body: '', bullets: ['First point', 'Second point', 'Third point'], notes: '' },
      { id: studioId('s'), layout: 'image', kicker: '', title: 'Image', body: '', bullets: [], notes: '', caption: 'Caption for the image above.' },
      { id: studioId('s'), layout: 'blank', kicker: 'Notes', title: 'Blank slide', body: 'Write freely, or add another slide.', bullets: [], notes: '' }
    ]
  }
}

/* ---------------------------------- design ---------------------------------- */

export type DesignElType = 'text' | 'rect' | 'ellipse' | 'button' | 'image' | 'line' | 'arrow'
export type DesignAlign = 'left' | 'center' | 'right'

const DESIGN_TYPES: DesignElType[] = ['text', 'rect', 'ellipse', 'button', 'image', 'line', 'arrow']

export interface DesignEl {
  id: string
  type: DesignElType
  x: number
  y: number
  w: number
  h: number
  text?: string
  fontSize?: number
  color?: string
  fill?: string
  /** Corner radius in px. `radius` is still accepted as a legacy input alias when normalising. */
  borderRadius?: number
  radius?: number
  weight?: number
  image?: string
  /** Text alignment inside the element box. */
  align?: DesignAlign
  /** Border (or line) colour. */
  stroke?: string
  /** Border (or line) thickness in px. */
  strokeWidth?: number
  /** Rotation in degrees around the element centre. */
  rotation?: number
  /** 0–1. */
  opacity?: number
  locked?: boolean
  hidden?: boolean
}

export interface DesignBoard { id: string; name: string; width: number; height: number; background: string; elements: DesignEl[] }
export interface DesignDoc { version: 1; artboards: DesignBoard[] }

export interface CommentAnchor { text?: string; selector?: string; slide?: number; elementId?: string }
export interface ArtifactComment {
  id: string
  body: string
  author: string
  createdAt: number
  resolved?: boolean
  anchor?: CommentAnchor
}

export function studioId(prefix: string): string {
  return prefix + Math.random().toString(36).slice(2, 8)
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function escAttr(s: unknown): string {
  return esc(s).replace(/'/g, '&#39;')
}

function unesc(s: unknown): string {
  return String(s ?? '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function stripTags(s: string): string {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .trim()
}

/** Accepts hex / rgb() / hsl() / plain colour keywords; anything else falls back. */
function cssColor(v: unknown, fallback: string): string {
  const s = String(v ?? '').trim()
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return s
  if (/^(?:rgb|hsl)a?\(\s*[\d.%,\s/]+\)$/i.test(s)) return s
  if (/^[a-z]{3,20}$/i.test(s)) return s
  return fallback
}

function fontKey(v: unknown, fallback: SlidesFontKey): SlidesFontKey {
  return FONT_KEYS.includes(v as SlidesFontKey) ? (v as SlidesFontKey) : fallback
}

function fontStack(key: SlidesFontKey | undefined): string {
  return (SLIDES_FONTS[fontKey(key, 'sans')] || SLIDES_FONTS.sans).stack
}

function fontKeyFromStack(stack: string): SlidesFontKey {
  const clean = String(stack || '').replace(/\s+/g, ' ').replace(/["']/g, "'").trim()
  for (const k of FONT_KEYS) {
    if (SLIDES_FONTS[k].stack.replace(/\s+/g, ' ').replace(/["']/g, "'") === clean) return k
  }
  return 'sans'
}

export function defaultDesignDoc(): DesignDoc {
  return {
    version: 1,
    artboards: [
      {
        id: studioId('b'), name: 'Desktop — 560px', width: 560, height: 360, background: '#ffffff',
        elements: [
          { id: studioId('e'), type: 'button', x: 34, y: 30, w: 72, h: 26, text: 'Badge', fill: '#f1f3f5', color: '#666666', fontSize: 13, borderRadius: 13, weight: 500, align: 'center' },
          { id: studioId('e'), type: 'text', x: 34, y: 68, w: 470, h: 44, text: 'Headline goes here', fontSize: 34, color: '#181818', weight: 700 },
          { id: studioId('e'), type: 'text', x: 34, y: 116, w: 470, h: 48, text: 'Supporting text for the first artboard. Click any text to edit it.', fontSize: 16, color: '#555555', weight: 400 },
          { id: studioId('e'), type: 'rect', x: 34, y: 176, w: 492, h: 110, fill: '#e6effa', borderRadius: 10 },
          { id: studioId('e'), type: 'button', x: 34, y: 300, w: 140, h: 40, text: 'Primary action', fill: '#007ecf', color: '#ffffff', fontSize: 15, borderRadius: 8, weight: 600, align: 'center' }
        ]
      },
      {
        id: studioId('b'), name: 'Mobile — 300px', width: 300, height: 520, background: '#ffffff',
        elements: [
          { id: studioId('e'), type: 'button', x: 26, y: 30, w: 66, h: 24, text: 'Badge', fill: '#f1f3f5', color: '#666666', fontSize: 12, borderRadius: 12, weight: 500, align: 'center' },
          { id: studioId('e'), type: 'text', x: 26, y: 66, w: 248, h: 66, text: 'Headline goes here', fontSize: 26, color: '#181818', weight: 700 },
          { id: studioId('e'), type: 'text', x: 26, y: 136, w: 248, h: 52, text: 'Supporting text for the mobile artboard.', fontSize: 14, color: '#555555', weight: 400 },
          { id: studioId('e'), type: 'rect', x: 26, y: 200, w: 248, h: 170, fill: '#e6effa', borderRadius: 10 },
          { id: studioId('e'), type: 'button', x: 26, y: 400, w: 136, h: 38, text: 'Primary action', fill: '#007ecf', color: '#ffffff', fontSize: 14, borderRadius: 8, weight: 600, align: 'center' }
        ]
      }
    ]
  }
}

/* ----------------------------- normalisation ----------------------------- */

function asString(v: unknown, fallback = ''): string { return typeof v === 'string' ? v : fallback }
function asNum(v: unknown, fallback: number): number { return typeof v === 'number' && Number.isFinite(v) ? v : fallback }
function clamp(v: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, v)) }

export function normalizeSlidesDoc(raw: unknown, title = ''): SlidesDoc {
  try {
    if (!raw || typeof raw !== 'object') return defaultSlidesDoc(title)
    const r = raw as Record<string, unknown>
    const th = (r.theme && typeof r.theme === 'object' ? r.theme : {}) as Record<string, unknown>
    const theme: SlidesTheme = {
      bg: cssColor(th.bg, DEFAULT_SLIDES_THEME.bg),
      fg: cssColor(th.fg, DEFAULT_SLIDES_THEME.fg),
      accent: cssColor(th.accent, DEFAULT_SLIDES_THEME.accent),
      muted: cssColor(th.muted, DEFAULT_SLIDES_THEME.muted),
      fontHead: fontKey(th.fontHead, DEFAULT_SLIDES_THEME.fontHead),
      fontBody: fontKey(th.fontBody, DEFAULT_SLIDES_THEME.fontBody)
    }
    const arr = Array.isArray(r.slides) ? r.slides : []
    const slides: SlideItem[] = []
    for (const s of arr.slice(0, 80)) {
      if (!s || typeof s !== 'object') continue
      const o = s as Record<string, unknown>
      const layoutRaw = asString(o.layout, 'blank')
      const layout: SlideLayout = SLIDE_LAYOUT_VALUES.includes(layoutRaw as SlideLayout) ? (layoutRaw as SlideLayout) : 'blank'
      slides.push({
        id: asString(o.id) || studioId('s'),
        layout,
        kicker: asString(o.kicker),
        title: asString(o.title),
        body: asString(o.body),
        bullets: Array.isArray(o.bullets) ? o.bullets.map((b) => asString(b)).filter((b) => b.trim().length > 0) : [],
        notes: asString(o.notes),
        image: asString(o.image) || undefined,
        caption: asString(o.caption) || undefined
      })
    }
    return { version: 1, theme, slides: slides.length ? slides : defaultSlidesDoc(title).slides }
  } catch { return defaultSlidesDoc(title) }
}

/** Corner radius of an element, honouring the legacy `radius` field. */
export function elRadius(el: Pick<DesignEl, 'borderRadius' | 'radius' | 'type'>): number {
  const v = el.borderRadius ?? el.radius
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, v)
  return el.type === 'ellipse' ? 9999 : el.type === 'button' ? 8 : 0
}

export function normalizeDesignDoc(raw: unknown): DesignDoc {
  try {
    if (!raw || typeof raw !== 'object') return defaultDesignDoc()
    const r = raw as Record<string, unknown>
    const arr = Array.isArray(r.artboards) ? r.artboards : []
    const artboards: DesignBoard[] = []
    for (const b of arr.slice(0, 40)) {
      if (!b || typeof b !== 'object') continue
      const o = b as Record<string, unknown>
      const els: DesignEl[] = []
      for (const e of (Array.isArray(o.elements) ? o.elements : []).slice(0, 400)) {
        if (!e || typeof e !== 'object') continue
        const q = e as Record<string, unknown>
        const type: DesignElType = DESIGN_TYPES.includes(q.type as DesignElType) ? (q.type as DesignElType) : 'rect'
        const isLine = type === 'line' || type === 'arrow'
        const alignRaw = asString(q.align, '')
        const align: DesignAlign = alignRaw === 'left' || alignRaw === 'center' || alignRaw === 'right' ? alignRaw : type === 'button' ? 'center' : 'left'
        const defaultRadius = type === 'ellipse' ? 9999 : type === 'button' ? 8 : 0
        const strokeRaw = asString(q.stroke)
        els.push({
          id: asString(q.id) || studioId('e'),
          type,
          x: asNum(q.x, 0), y: asNum(q.y, 0), w: Math.max(1, asNum(q.w, 100)), h: Math.max(1, asNum(q.h, 40)),
          text: asString(q.text),
          fontSize: Math.max(4, asNum(q.fontSize, 16)),
          color: asString(q.color, '#181818') || '#181818',
          fill: asString(q.fill, type === 'button' ? '#007ecf' : isLine ? '#181818' : '#e6effa') || '#e6effa',
          borderRadius: Math.max(0, Math.min(9999, asNum(q.borderRadius, asNum(q.radius, defaultRadius)))),
          weight: Math.max(100, Math.min(900, asNum(q.weight, type === 'text' ? 400 : 600))),
          image: asString(q.image) || undefined,
          align,
          stroke: strokeRaw ? cssColor(strokeRaw, '#181818') : undefined,
          strokeWidth: clamp(asNum(q.strokeWidth, isLine ? 3 : 0), 0, 40),
          rotation: clamp(asNum(q.rotation, 0), -360, 360),
          opacity: clamp(asNum(q.opacity, 1), 0, 1),
          locked: Boolean(q.locked),
          hidden: Boolean(q.hidden)
        })
      }
      artboards.push({
        id: asString(o.id) || studioId('b'),
        name: asString(o.name, 'Artboard'),
        width: Math.max(120, asNum(o.width, 560)),
        height: Math.max(120, asNum(o.height, 360)),
        background: cssColor(o.background, '#ffffff'),
        elements: els
      })
    }
    return { version: 1, artboards: artboards.length ? artboards : defaultDesignDoc().artboards }
  } catch { return defaultDesignDoc() }
}

export function normalizeComments(raw: unknown): ArtifactComment[] {
  try {
    const arr = Array.isArray(raw) ? raw : []
    const out: ArtifactComment[] = []
    for (const c of arr.slice(0, 1000)) {
      if (!c || typeof c !== 'object') continue
      const o = c as Record<string, unknown>
      const body = asString(o.body).trim()
      if (!body) continue
      const a = o.anchor && typeof o.anchor === 'object' ? (o.anchor as Record<string, unknown>) : null
      out.push({
        id: asString(o.id) || studioId('c'),
        body,
        author: asString(o.author, 'You'),
        createdAt: asNum(o.createdAt, Date.now()),
        resolved: Boolean(o.resolved),
        anchor: a ? {
          text: asString(a.text) || undefined,
          selector: asString(a.selector) || undefined,
          slide: typeof a.slide === 'number' ? a.slide : undefined,
          elementId: asString(a.elementId) || undefined
        } : undefined
      })
    }
    return out
  } catch { return [] }
}

/* ------------------------------ studio helpers ------------------------------ */

export type LayerMove = 'up' | 'down' | 'top' | 'bottom'

/** Reorders an id-keyed layer list. Later entries paint on top (higher z-order). */
export function moveLayer<T extends { id: string }>(items: T[], id: string, move: LayerMove): T[] {
  const from = items.findIndex((it) => it.id === id)
  if (from < 0) return items
  const to = move === 'top' ? items.length - 1 : move === 'bottom' ? 0 : move === 'up' ? Math.min(items.length - 1, from + 1) : Math.max(0, from - 1)
  if (to === from) return items
  const next = items.slice()
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export function layerLabel(el: DesignEl): string {
  const t = (el.text || '').replace(/\s+/g, ' ').trim()
  if (el.type === 'text') return t ? (t.length > 24 ? t.slice(0, 23) + '…' : t) : 'Text'
  if (el.type === 'button') return t ? 'Button · ' + (t.length > 16 ? t.slice(0, 15) + '…' : t) : 'Button'
  if (el.type === 'rect') return 'Rectangle'
  if (el.type === 'ellipse') return 'Ellipse'
  if (el.type === 'image') return 'Image'
  if (el.type === 'line') return 'Line'
  return 'Arrow'
}

export type BoxAlign = 'left' | 'center-h' | 'right' | 'top' | 'middle' | 'bottom'

/** New top-left position for an element aligned inside its artboard. */
export function alignElementToBoard(el: Pick<DesignEl, 'x' | 'y' | 'w' | 'h'>, boardW: number, boardH: number, align: BoxAlign): { x: number; y: number } {
  let x = el.x
  let y = el.y
  if (align === 'left') x = 0
  else if (align === 'center-h') x = (boardW - el.w) / 2
  else if (align === 'right') x = boardW - el.w
  else if (align === 'top') y = 0
  else if (align === 'middle') y = (boardH - el.h) / 2
  else if (align === 'bottom') y = boardH - el.h
  return { x: Math.round(x), y: Math.round(y) }
}

export function duplicateSlide(slide: SlideItem): SlideItem {
  return { ...slide, id: studioId('s'), bullets: [...slide.bullets] }
}

export function duplicateDesignElement(el: DesignEl): DesignEl {
  return { ...el, id: studioId('e'), x: el.x + 12, y: el.y + 12, locked: false, hidden: false }
}

export interface LineShape { stroke: string; strokeWidth: number; x1: number; y1: number; x2: number; y2: number; head: string }

/** Geometry for a line/arrow element drawn left-to-right through the middle of its box. */
export function lineShape(el: Pick<DesignEl, 'type' | 'w' | 'h' | 'stroke' | 'strokeWidth' | 'color' | 'fill'>): LineShape {
  const w = Math.max(1, el.w)
  const h = Math.max(1, el.h)
  const cy = h / 2
  const r2 = (n: number): number => Math.round(n * 100) / 100
  const strokeWidth = Math.max(1, el.strokeWidth || 3)
  const stroke = el.stroke || (el.type === 'line' || el.type === 'arrow' ? el.color : '') || '#181818'
  if (el.type !== 'arrow') return { stroke, strokeWidth, x1: 0, y1: r2(cy), x2: w, y2: r2(cy), head: '' }
  const a = Math.max(9, strokeWidth * 3.4)
  return {
    stroke,
    strokeWidth,
    x1: 0,
    y1: r2(cy),
    x2: r2(Math.max(1, w - a * 0.55)),
    y2: r2(cy),
    head: r2(w) + ',' + r2(cy) + ' ' + r2(w - a) + ',' + r2(cy - a * 0.58) + ' ' + r2(w - a * 0.82) + ',' + r2(cy) + ' ' + r2(w - a) + ',' + r2(cy + a * 0.58)
  }
}

/* ----------------------------- slide renderer ----------------------------- */

function slideInner(s: SlideItem, index: number): string {
  const kicker = s.kicker ? '<div class="kicker">' + esc(s.kicker) + '</div>' : ''
  const title = esc(s.title)
  const body = esc(s.body)
  const list = s.bullets.map((b) => '<li>' + esc(b) + '</li>').join('')
  if (s.layout === 'title') {
    return kicker + '<h1>' + title + '</h1>' + (s.body ? '<p>' + body + '</p>' : '')
  }
  if (s.layout === 'bullets') {
    return kicker + '<h2>' + title + '</h2>' + (s.body ? '<p class="intro">' + body + '</p>' : '') + '<ul>' + list + '</ul>'
  }
  if (s.layout === 'two-column') {
    return kicker + (s.title ? '<h2>' + title + '</h2>' : '') +
      '<div class="cols"><div class="col">' + (s.body ? '<p>' + body + '</p>' : '') + '</div><div class="col col-r">' + (list ? '<ul>' + list + '</ul>' : '') + '</div></div>'
  }
  if (s.layout === 'quote') {
    return kicker +
      '<div class="quote-mark" aria-hidden="true">\u201c</div>' +
      '<blockquote class="quote">' + title + '</blockquote>' +
      (s.body ? '<div class="quote-attr">' + body + '</div>' : '')
  }
  if (s.layout === 'section') {
    return '<div class="section-num" aria-hidden="true">' + String(index + 1).padStart(2, '0') + '</div>' + kicker +
      (s.title ? '<h1>' + title + '</h1>' : '') + (s.body ? '<p>' + body + '</p>' : '')
  }
  if (s.layout === 'image') {
    const fig = s.image
      ? '<div class="fig" role="img" aria-label="' + escAttr(s.caption || s.title || 'Slide image') + '" style="background:#000 url(&quot;' + escAttr(s.image) + '&quot;) center/cover no-repeat"></div>'
      : '<div class="fig">Image placeholder — choose an image in the editor</div>'
    return kicker + (s.title ? '<h2>' + title + '</h2>' : '') + fig + (s.caption ? '<div class="cap">' + esc(s.caption) + '</div>' : '')
  }
  return kicker + (s.title ? '<h1>' + title + '</h1>' : '') + (s.body ? '<p>' + body + '</p>' : '')
}

export function renderSlidesHtml(doc: SlidesDoc, title: string): string {
  const bg = cssColor(doc.theme.bg, DEFAULT_SLIDES_THEME.bg)
  const fg = cssColor(doc.theme.fg, DEFAULT_SLIDES_THEME.fg)
  const accent = cssColor(doc.theme.accent, DEFAULT_SLIDES_THEME.accent)
  const muted = cssColor(doc.theme.muted, DEFAULT_SLIDES_THEME.muted)
  const headStack = fontStack(doc.theme.fontHead)
  const bodyStack = fontStack(doc.theme.fontBody)
  const slides = doc.slides.map((s, i) => {
    const layout = SLIDE_LAYOUT_VALUES.includes(s.layout) ? s.layout : 'blank'
    const cls = 'slide layout-' + layout + (i === 0 ? ' active' : '')
    const attrs = 'class="' + cls + '" data-layout="' + layout +
      '" data-title="' + escAttr(s.title || ('Slide ' + (i + 1))) +
      '" data-notes="' + escAttr(s.notes || '') + '"'
    return '<section ' + attrs + '>' + slideInner({ ...s, layout }, i) + '</section>'
  }).join('\n')

  const css = `:root{--bg:${bg};--fg:${fg};--accent:${accent};--muted:${muted};--font-head:${headStack};--font-body:${bodyStack}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font-family:var(--font-body);-webkit-font-smoothing:antialiased}
.deck{position:relative;width:100vw;height:100vh;overflow:hidden;background:radial-gradient(1100px 640px at 10% -12%,color-mix(in srgb,var(--accent) 22%,transparent),transparent 62%),radial-gradient(820px 560px at 108% 112%,color-mix(in srgb,var(--accent) 11%,transparent),transparent 58%),var(--bg)}
.slide{position:absolute;inset:0;display:none;flex-direction:column;justify-content:center;padding:8vh 10vw;font-family:var(--font-body)}
.slide.active{display:flex;animation:rise .4s cubic-bezier(.2,.7,.2,1) both}
@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.slide.active{animation:none}}
.slide h1{font-family:var(--font-head);font-size:clamp(38px,5.6vw,72px);margin:0 0 18px;line-height:1.04;letter-spacing:-.02em;font-weight:700}
.slide h2{font-family:var(--font-head);font-size:clamp(28px,3.6vw,46px);margin:0 0 20px;line-height:1.1;letter-spacing:-.015em;font-weight:700}
.slide p,.slide li{font-size:clamp(17px,1.9vw,26px);line-height:1.5;color:var(--fg);opacity:.86}
.slide p{max-width:30em;margin:0;white-space:pre-line}
.slide p.intro{margin-bottom:14px}
.kicker{display:flex;align-items:center;gap:10px;letter-spacing:.18em;text-transform:uppercase;color:var(--accent);font-size:clamp(11px,1vw,15px);font-weight:600;margin-bottom:16px;min-height:1em}
.kicker::before{content:'';width:26px;height:2px;border-radius:2px;background:var(--accent);flex:none}
.slide ul{margin:8px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:clamp(8px,1.2vh,14px)}
.slide li{position:relative;padding-left:30px;opacity:.9}
.slide li::before{content:'';position:absolute;left:4px;top:.62em;width:8px;height:8px;border-radius:2px;background:var(--accent);transform:rotate(45deg)}
.slide.layout-title h1{font-size:clamp(44px,7vw,96px);max-width:14ch;line-height:1}
.slide.layout-title p{font-size:clamp(18px,2.1vw,30px);opacity:.78;max-width:26em;margin-top:6px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:clamp(20px,4vw,64px);align-items:start;flex:1;min-height:0;max-height:64vh}
.col{min-width:0}
.col-r{padding-left:clamp(16px,2.5vw,40px);border-left:1px solid color-mix(in srgb,var(--fg) 16%,transparent)}
.col-r ul{margin-top:0}
.fig{flex:1;border-radius:18px;background:linear-gradient(135deg,#007ecf,#6d5bd0 55%,#e2607a);display:flex;align-items:flex-end;padding:22px;font-size:20px;color:#fff;min-height:38vh}
.cap{margin-top:14px;font-size:clamp(13px,1.2vw,18px);color:var(--muted)}
.slide.layout-quote{padding-left:14vw;padding-right:14vw}
.quote-mark{font-family:var(--font-head);font-size:clamp(72px,10vw,150px);line-height:.6;height:.52em;color:var(--accent);opacity:.92;margin-bottom:12px}
.quote{font-family:var(--font-head);font-size:clamp(30px,4.4vw,58px);line-height:1.16;margin:0;font-weight:600;letter-spacing:-.015em;max-width:22em}
.quote-attr{margin-top:28px;display:flex;align-items:center;gap:12px;font-size:clamp(15px,1.5vw,22px);color:var(--muted);white-space:pre-line}
.quote-attr::before{content:'';width:34px;height:1px;background:var(--muted);opacity:.6;flex:none}
.slide.layout-section{padding-left:12vw}
.section-num{font-family:var(--font-head);font-size:clamp(13px,1.3vw,18px);letter-spacing:.22em;color:var(--muted);margin-bottom:16px;font-variant-numeric:tabular-nums}
.slide.layout-section h1{font-size:clamp(52px,8vw,110px);max-width:12em;margin-bottom:16px}
.nav{position:fixed;right:18px;bottom:16px;display:flex;gap:8px;z-index:5}
.nav button{background:color-mix(in srgb,var(--fg) 10%,transparent);color:var(--fg);border:1px solid color-mix(in srgb,var(--fg) 18%,transparent);border-radius:999px;padding:9px 16px;font:inherit;font-size:14px;cursor:pointer;backdrop-filter:blur(8px);transition:background .15s,border-color .15s}
.nav button:hover{background:color-mix(in srgb,var(--fg) 18%,transparent);border-color:var(--accent)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#bar{position:fixed;left:0;bottom:0;height:4px;width:0;background:var(--accent);transition:width .25s;z-index:6}
#count{position:fixed;left:18px;bottom:16px;color:var(--muted);font-size:14px;z-index:5;font-variant-numeric:tabular-nums}
.notes{position:fixed;left:0;right:0;bottom:0;max-height:34vh;overflow:auto;padding:18px 22px 44px;background:color-mix(in srgb,#000 74%,transparent);backdrop-filter:blur(10px);color:#fff;font-size:16px;line-height:1.5;white-space:pre-wrap;z-index:7;border-top:2px solid var(--accent)}
.notes[hidden]{display:none}
.overview{position:fixed;inset:0;background:color-mix(in srgb,#000 78%,transparent);backdrop-filter:blur(6px);z-index:8;display:flex;align-items:center;justify-content:center;padding:6vh 6vw}
.overview[hidden]{display:none}
.ov-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;width:min(980px,100%);max-height:100%;overflow:auto}
.ov-i{display:flex;align-items:center;gap:12px;text-align:left;background:color-mix(in srgb,var(--fg) 10%,transparent);color:var(--fg);border:1px solid color-mix(in srgb,var(--fg) 18%,transparent);border-radius:14px;padding:14px 16px;font:inherit;font-size:15px;cursor:pointer}
.ov-i:hover{border-color:var(--accent)}
.ov-i.is-on{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 24%,transparent)}
.ov-i b{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;flex:none}
.ov-i span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
@page{size:13.333in 7.5in;margin:0}
@media print{html,body{height:auto;background:var(--bg)}.deck{width:100vw;height:100vh;overflow:visible;background:var(--bg)}.slide{display:flex !important;position:relative;width:100vw;height:100vh;page-break-after:always;break-after:page;animation:none !important}.nav,#count,#bar,.notes,.overview{display:none !important}}`

  const script = `(function(){
  var slides=[].slice.call(document.querySelectorAll('.slide'));
  var i=0,ovOpen=false,notesOpen=false;
  var countEl=document.getElementById('count'),barEl=document.getElementById('bar'),notesEl=document.getElementById('notes'),ovEl=document.getElementById('overview'),ovList=document.getElementById('ov-list');
  function pad(n){return (n<9?'0':'')+(n+1)}
  function show(n){
    if(!slides.length)return;
    i=Math.max(0,Math.min(slides.length-1,n));
    slides.forEach(function(s,j){s.classList.toggle('active',j===i);s.setAttribute('aria-hidden',j===i?'false':'true')});
    countEl.textContent=(i+1)+' / '+slides.length;
    barEl.style.width=((i+1)/slides.length*100)+'%';
    if(notesEl){notesEl.textContent=slides[i].getAttribute('data-notes')||'No speaker notes for this slide.';notesEl.hidden=!notesOpen}
    if(ovOpen){[].forEach.call(ovList.children,function(b,j){b.classList.toggle('is-on',j===i)})}
  }
  function toggleNotes(){notesOpen=!notesOpen;show(i)}
  function toggleOverview(force){
    ovOpen=typeof force==='boolean'?force:!ovOpen;
    if(ovOpen){
      ovList.innerHTML='';
      slides.forEach(function(s,j){
        var b=document.createElement('button');b.type='button';b.className='ov-i'+(j===i?' is-on':'');
        var num=document.createElement('b');num.textContent=pad(j);
        var txt=document.createElement('span');txt.textContent=s.getAttribute('data-title')||('Slide '+(j+1));
        b.appendChild(num);b.appendChild(txt);
        b.onclick=function(){toggleOverview(false);show(j)};
        ovList.appendChild(b);
      });
    }
    ovEl.hidden=!ovOpen;
  }
  var prev=document.getElementById('prev'),next=document.getElementById('next'),ovBtn=document.getElementById('ov-btn');
  if(prev)prev.onclick=function(){show(i-1)};
  if(next)next.onclick=function(){show(i+1)};
  if(ovBtn)ovBtn.onclick=function(){toggleOverview()};
  if(ovEl)ovEl.addEventListener('click',function(e){if(e.target===ovEl)toggleOverview(false)});
  document.addEventListener('keydown',function(e){
    if(e.metaKey||e.ctrlKey||e.altKey)return;
    var k=e.key;
    if(k==='ArrowRight'||k==='PageDown'||k===' '||k==='ArrowDown'){e.preventDefault();show(i+1)}
    else if(k==='ArrowLeft'||k==='PageUp'||k==='ArrowUp'){e.preventDefault();show(i-1)}
    else if(k==='Home'){e.preventDefault();show(0)}
    else if(k==='End'){e.preventDefault();show(slides.length-1)}
    else if(k==='n'||k==='N'){toggleNotes()}
    else if(k==='o'||k==='O'){toggleOverview()}
    else if(k==='Escape'&&ovOpen){toggleOverview(false)}
    else if(k==='f'||k==='F'){
      if(document.fullscreenElement){if(document.exitFullscreen)document.exitFullscreen()}
      else if(document.documentElement.requestFullscreen){var p=document.documentElement.requestFullscreen();if(p&&p.catch)p.catch(function(){})}
    }
  });
  show(0);
})();`

  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title>\n' +
    '<style>' + css + '</style></head><body>\n' +
    '<div class="deck" id="deck">\n' + slides + '\n</div>\n' +
    '<div id="count" aria-live="polite"></div>\n' +
    '<div class="nav"><button id="prev" type="button" aria-label="Previous slide">&#8592; Prev</button><button id="ov-btn" type="button" aria-label="Slide overview">Overview</button><button id="next" type="button" aria-label="Next slide">Next &#8594;</button></div>\n' +
    '<div id="bar"></div>\n' +
    '<aside class="notes" id="notes" aria-label="Speaker notes" hidden></aside>\n' +
    '<div class="overview" id="overview" role="dialog" aria-modal="true" aria-label="Slide overview" hidden><div class="ov-list" id="ov-list"></div></div>\n' +
    '<script>' + script + '</script>\n' +
    '</body></html>'
}

/* ----------------------------- design renderer ----------------------------- */

function designElHtml(e: DesignEl): string {
  const w = Math.max(1, e.w)
  const h = Math.max(1, e.h)
  const r = elRadius(e)
  const align: DesignAlign = e.align === 'center' || e.align === 'right' ? e.align : 'left'
  const isLine = e.type === 'line' || e.type === 'arrow'
  const style: string[] = [
    'position:absolute',
    'left:' + e.x + 'px',
    'top:' + e.y + 'px',
    'width:' + w + 'px',
    'height:' + h + 'px',
    'box-sizing:border-box'
  ]
  if (e.hidden) style.push('display:none')
  const opacity = typeof e.opacity === 'number' ? Math.max(0, Math.min(1, e.opacity)) : 1
  if (opacity < 1) style.push('opacity:' + opacity)
  if (e.rotation) style.push('transform:rotate(' + e.rotation + 'deg)', 'transform-origin:center center')
  const stroke = e.stroke ? cssColor(e.stroke, '#181818') : ''
  const sw = Math.max(0, e.strokeWidth || 0)
  const hasStroke = !!stroke && sw > 0 && !isLine
  const attrs = 'class="el" data-el="' + escAttr(e.id) + '" data-type="' + e.type + '"' + (e.locked ? ' data-locked="1"' : '')

  if (e.type === 'image') {
    if (r > 0) style.push('border-radius:' + r + 'px')
    if (hasStroke) style.push('border:' + sw + 'px solid ' + stroke)
    if (e.image) {
      return '<img ' + attrs + ' alt="" src="' + escAttr(e.image) + '" style="' + style.join(';') + ';object-fit:cover">'
    }
    style.push('background:' + cssColor(e.fill, '#e6effa'))
    return '<div ' + attrs + ' style="' + style.join(';') + '"></div>'
  }
  if (e.type === 'rect') {
    style.push('background:' + cssColor(e.fill, '#e6effa'))
    if (r > 0) style.push('border-radius:' + r + 'px')
    if (hasStroke) style.push('border:' + sw + 'px solid ' + stroke)
    return '<div ' + attrs + ' style="' + style.join(';') + '"></div>'
  }
  if (e.type === 'ellipse') {
    style.push('background:' + cssColor(e.fill, '#e6effa'), 'border-radius:9999px')
    if (hasStroke) style.push('border:' + sw + 'px solid ' + stroke)
    return '<div ' + attrs + ' style="' + style.join(';') + '"></div>'
  }
  if (e.type === 'button') {
    const justify = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start'
    style.push('display:flex', 'align-items:center', 'justify-content:' + justify, 'text-align:' + align,
      'background:' + cssColor(e.fill, '#007ecf'), 'color:' + cssColor(e.color, '#ffffff'),
      'font-size:' + (e.fontSize || 15) + 'px', 'font-weight:' + (e.weight || 600),
      'border-radius:' + r + 'px', 'padding:0 10px', 'overflow:hidden')
    if (hasStroke) style.push('border:' + sw + 'px solid ' + stroke)
    return '<div ' + attrs + ' style="' + style.join(';') + '">' + esc(e.text || 'Button') + '</div>'
  }
  if (isLine) {
    const sh = lineShape(e)
    style.push('color:' + sh.stroke)
    const inner = '<svg width="100%" height="100%" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true" style="display:block;overflow:visible">' +
      '<line x1="' + sh.x1 + '" y1="' + sh.y1 + '" x2="' + sh.x2 + '" y2="' + sh.y2 + '" stroke="' + escAttr(sh.stroke) + '" stroke-width="' + sh.strokeWidth + '" stroke-linecap="round"/>' +
      (sh.head ? '<polygon points="' + sh.head + '" fill="' + escAttr(sh.stroke) + '"/>' : '') +
      '</svg>'
    return '<div ' + attrs + ' style="' + style.join(';') + '">' + inner + '</div>'
  }
  style.push('color:' + cssColor(e.color, '#181818'), 'font-size:' + (e.fontSize || 16) + 'px', 'font-weight:' + (e.weight || 400),
    'line-height:1.25', 'text-align:' + align, 'white-space:pre-wrap', 'overflow:hidden')
  if (r > 0) style.push('border-radius:' + r + 'px')
  if (hasStroke) style.push('border:' + sw + 'px solid ' + stroke)
  return '<div ' + attrs + ' style="' + style.join(';') + '">' + esc(e.text || '') + '</div>'
}

export function renderDesignHtml(doc: DesignDoc, title: string): string {
  const boards = doc.artboards.map((b) => {
    const els = b.elements.map(designElHtml).join('\n')
    return '<div class="board" data-board="' + escAttr(b.id) + '" style="width:' + b.width + 'px;height:' + b.height + 'px;background:' + cssColor(b.background, '#ffffff') + '">' +
      '<div class="lbl">' + esc(b.name) + '</div>' + els + '</div>'
  }).join('\n')
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title>\n' +
    '<style>*{box-sizing:border-box}html,body{margin:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;background:#1b1b1b;background-image:radial-gradient(#3a3a3a 1px,transparent 1px);background-size:22px 22px;color:#ececec}' +
    '.wrap{display:flex;flex-wrap:wrap;gap:52px;padding:52px;align-items:flex-start}.board{position:relative;flex:none;border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.45);color:#181818;overflow:visible}.lbl{position:absolute;top:-26px;left:2px;right:0;color:#9a9a9a;font-size:13px;white-space:nowrap}' +
    '.el svg{display:block}' +
    '@media print{html,body{background:#fff;background-image:none;color:#000}.wrap{gap:24px;padding:24px}.board{box-shadow:none;page-break-inside:avoid}.lbl{color:#666}}</style></head><body>\n<div class="wrap">\n' + boards + '\n</div></body></html>'
}

/* ----------------------------- HTML -> model fallbacks ----------------------------- */

export function parseSlidesHtml(html: string): SlidesDoc | null {
  try {
    const src = String(html || '')
    const rootCss = (src.match(/:root\{([^}]*)\}/) || [])[1] || ''
    const cssVar = (name: string): string => {
      const m = rootCss.match(new RegExp('(?:^|[;{])\\s*--' + name + '\\s*:\\s*([^;}]*)'))
      return m ? m[1].trim() : ''
    }
    const theme: SlidesTheme = {
      bg: cssColor(cssVar('bg'), DEFAULT_SLIDES_THEME.bg),
      fg: cssColor(cssVar('fg'), DEFAULT_SLIDES_THEME.fg),
      accent: cssColor(cssVar('accent'), DEFAULT_SLIDES_THEME.accent),
      muted: cssColor(cssVar('muted'), DEFAULT_SLIDES_THEME.muted),
      fontHead: fontKeyFromStack(cssVar('font-head')),
      fontBody: fontKeyFromStack(cssVar('font-body'))
    }
    const slides: SlideItem[] = []
    const sectionRe = /<section([^>]*class="[^"]*\bslide\b[^"]*"[^>]*)>([\s\S]*?)<\/section>/gi
    for (const m of src.matchAll(sectionRe)) {
      const attrs = m[1]
      const inner = m[2]
      const kicker = stripTags((inner.match(/class="[^"]*\bkicker\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i) || [])[1] || '')
      const h1 = stripTags((inner.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '')
      const h2 = stripTags((inner.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || '')
      const quote = stripTags((inner.match(/<blockquote[^>]*class="[^"]*\bquote\b[^"]*"[^>]*>([\s\S]*?)<\/blockquote>/i) || [])[1] || '')
      const quoteAttr = stripTags((inner.match(/class="[^"]*\bquote-attr\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i) || [])[1] || '')
      const bullets = Array.from(inner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)).map((x) => stripTags(x[1])).filter((b) => b.length > 0)
      const p = stripTags((inner.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '')
      const caption = stripTags((inner.match(/class="[^"]*\bcap\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '')
      const hasFig = /class="[^"]*\bfig\b/i.test(inner)
      const layoutAttr = (attrs.match(/data-layout="([^"]+)"/i) || [])[1] || ''
      let layout: SlideLayout
      if (SLIDE_LAYOUT_VALUES.includes(layoutAttr as SlideLayout)) layout = layoutAttr as SlideLayout
      else if (hasFig) layout = 'image'
      else if (/class="[^"]*\bcols\b/i.test(inner)) layout = 'two-column'
      else if (/class="[^"]*\bquote\b/i.test(inner)) layout = 'quote'
      else if (/class="[^"]*\bsection-num\b/i.test(inner)) layout = 'section'
      else if (bullets.length) layout = 'bullets'
      else if (h1 && !h2) layout = 'title'
      else layout = 'blank'
      const figStyle = (inner.match(/class="[^"]*\bfig\b[^"]*"[^>]*style="([^"]*)"/i) || [])[1] || ''
      const imgUrl = (figStyle.match(/url\(\s*(?:&quot;|&#39;|'|")([\s\S]*?)(?:&quot;|&#39;|'|")\s*\)/i) || [])[1] || ''
      const notesRaw = (attrs.match(/data-notes="([\s\S]*?)"/i) || [])[1] || ''
      const title = layout === 'quote' ? (quote || h1 || h2) : (h1 || h2)
      slides.push({
        id: studioId('s'),
        layout,
        kicker,
        title,
        body: layout === 'quote' ? quoteAttr : layout === 'image' ? '' : p,
        bullets,
        notes: unesc(notesRaw),
        image: imgUrl ? unesc(imgUrl) : undefined,
        caption: caption || undefined
      })
    }
    if (!slides.length) return null
    return normalizeSlidesDoc({ version: 1, theme, slides })
  } catch { return null }
}

function extractDivBlocks(html: string, cls: string): { attrs: string; inner: string }[] {
  const out: { attrs: string; inner: string }[] = []
  const opener = new RegExp('<div([^>]*class="[^"]*\\b' + cls + '\\b[^"]*"[^>]*)>', 'gi')
  let m: RegExpExecArray | null
  while ((m = opener.exec(html))) {
    const attrs = m[1]
    const contentStart = m.index + m[0].length
    const tagRe = /<div\b[^>]*>|<\/div>/gi
    tagRe.lastIndex = contentStart
    let depth = 1
    let t: RegExpExecArray | null
    let end = html.length
    while ((t = tagRe.exec(html))) {
      if (t[0].toLowerCase().startsWith('</')) depth--
      else depth++
      if (depth === 0) { end = t.index; break }
    }
    out.push({ attrs, inner: html.slice(contentStart, end) })
    opener.lastIndex = Math.max(opener.lastIndex, end)
  }
  return out
}

export function parseDesignHtml(html: string): DesignDoc | null {
  try {
    const blocks = extractDivBlocks(String(html || ''), 'board')
    if (!blocks.length) return null
    const artboards: DesignBoard[] = []
    for (const b of blocks.slice(0, 40)) {
      const style = (b.attrs.match(/style="([^"]*)"/i) || [])[1] || ''
      const wm = style.match(/width:\s*(\d+(?:\.\d+)?)px/i)
      const hm = style.match(/height:\s*(\d+(?:\.\d+)?)px/i)
      const bm = style.match(/background(?:-color)?:\s*([^;"]+)/i)
      const name = stripTags((b.inner.match(/class="[^"]*\blbl\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '') || ('Artboard ' + (artboards.length + 1))
      const width = wm ? Number(wm[1]) : /\bb2\b/.test(b.attrs) ? 300 : /\bb1\b/.test(b.attrs) ? 560 : 560
      const height = hm ? Number(hm[1]) : /\bb2\b/.test(b.attrs) ? 520 : /\bb1\b/.test(b.attrs) ? 360 : 360
      const background = bm ? bm[1].trim() : '#ffffff'
      const elements: DesignEl[] = []
      // Prefer the editor's own rendered elements (div.el / img.el with inline styles) for exact round-trip.
      const cssMap = (raw: string): Record<string, string> => {
        const map: Record<string, string> = {}
        for (const part of String(raw || '').split(';')) {
          const ci = part.indexOf(':')
          if (ci > 0) map[part.slice(0, ci).trim().toLowerCase()] = part.slice(ci + 1).trim()
        }
        return map
      }
      const px = (v: string | undefined, fb: number): number => { const n = parseFloat(String(v || '')); return Number.isFinite(n) ? n : fb }
      const common = (attrs: string, sm: Record<string, string>): Pick<DesignEl, 'id' | 'x' | 'y' | 'w' | 'h' | 'rotation' | 'opacity' | 'locked' | 'hidden'> => {
        const tr = (sm['transform'] || '').match(/rotate\(\s*(-?[\d.]+)deg\s*\)/i)
        const show = sm['display']
        return {
          id: unesc((attrs.match(/data-el="([^"]+)"/i) || [])[1] || '') || studioId('e'),
          x: px(sm['left'], 0), y: px(sm['top'], 0),
          w: Math.max(1, px(sm['width'], 100)), h: Math.max(1, px(sm['height'], 40)),
          rotation: tr ? Number(tr[1]) : 0,
          opacity: px(sm['opacity'], 1),
          locked: /data-locked="1"/i.test(attrs) || undefined,
          hidden: show === 'none' || undefined
        }
      }
      const parsed: { at: number; el: DesignEl }[] = []
      const dataType = (attrs: string): DesignElType | null => {
        const dt = (attrs.match(/data-type="([^"]+)"/i) || [])[1] || ''
        return DESIGN_TYPES.includes(dt as DesignElType) ? (dt as DesignElType) : null
      }
      for (const em of b.inner.matchAll(/<div([^>]*class="el"[^>]*)>([\s\S]*?)<\/div>/gi)) {
        const attrs = em[1]
        const sm = cssMap((attrs.match(/style="([^"]*)"/i) || [])[1] || '')
        const fill = sm['background'] || sm['background-color']
        const explicit = dataType(attrs)
        let type: DesignElType
        if (explicit) type = explicit
        else if (fill && !sm['color']) type = 'rect'
        else if (sm['display'] === 'flex') type = 'button'
        else type = 'text'
        const isLine = type === 'line' || type === 'arrow'
        const isShape = type === 'rect' || type === 'ellipse' || type === 'image'
        const bm2 = (sm['border'] || '').match(/([\d.]+)px\s+solid\s+(.+)/i)
        let stroke = bm2 ? bm2[2].trim() : ''
        let strokeWidth = bm2 ? Number(bm2[1]) : 0
        let strokeAttr = ''
        if (isLine) {
          const ls = em[2].match(/\bstroke="([^"]+)"/i)
          const lw = em[2].match(/\bstroke-width="([\d.]+)"/i)
          strokeAttr = ls ? unesc(ls[1]) : ''
          stroke = ls ? unesc(ls[1]) : (sm['color'] || '#181818')
          strokeWidth = lw ? Number(lw[1]) : 3
        }
        const ta = sm['text-align']
        const align: DesignAlign = ta === 'left' || ta === 'center' || ta === 'right' ? ta : type === 'button' ? 'center' : 'left'
        parsed.push({
          at: em.index ?? 0,
          el: {
            ...common(attrs, sm),
            type,
            text: isLine || isShape ? undefined : stripTags(em[2]),
            fontSize: px(sm['font-size'], type === 'button' ? 15 : 16),
            color: sm['color'] || '#181818',
            fill: fill || (type === 'button' ? '#007ecf' : isLine ? (strokeAttr || '#181818') : '#e6effa'),
            borderRadius: px(sm['border-radius'], type === 'ellipse' ? 9999 : type === 'button' ? 8 : 0),
            weight: px(sm['font-weight'], type === 'text' ? 400 : 600),
            align,
            stroke: stroke || undefined,
            strokeWidth
          }
        })
      }
      for (const im of b.inner.matchAll(/<img([^>]*class="el"[^>]*)>/gi)) {
        const attrs = im[1]
        const sm = cssMap((attrs.match(/style="([^"]*)"/i) || [])[1] || '')
        const src = (attrs.match(/src="([^"]*)"/i) || [])[1] || ''
        const bm2 = (sm['border'] || '').match(/([\d.]+)px\s+solid\s+(.+)/i)
        parsed.push({
          at: im.index ?? 0,
          el: {
            ...common(attrs, sm),
            type: 'image',
            image: unesc(src),
            borderRadius: px(sm['border-radius'], 0),
            fontSize: 16, color: '#181818', fill: '#e6effa', weight: 400, align: 'left',
            stroke: bm2 ? bm2[2].trim() : undefined,
            strokeWidth: bm2 ? Number(bm2[1]) : 0
          }
        })
      }
      parsed.sort((a, z) => a.at - z.at).forEach((x) => elements.push(x.el))
      if (elements.length) { artboards.push({ id: studioId('b'), name, width, height, background, elements }); continue }
      let y = 30
      const addText = (text: string, fontSize: number, color: string, weight: number, h: number): void => {
        if (!text) return
        elements.push({ id: studioId('e'), type: 'text', x: 32, y, w: Math.max(80, width - 64), h, text, fontSize, color, weight })
        y += h + 10
      }
      const chip = stripTags((b.inner.match(/class="[^"]*\bchip\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div)>/i) || [])[1] || '')
      if (chip) {
        elements.push({ id: studioId('e'), type: 'button', x: 32, y, w: 72, h: 26, text: chip, fill: '#f1f3f5', color: '#666666', fontSize: 13, borderRadius: 13, weight: 500 })
        y += 38
      }
      const h1 = stripTags((b.inner.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '')
      addText(h1, width < 400 ? 26 : 30, '#181818', 700, 42)
      const p = stripTags((b.inner.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '')
      addText(p, 15, '#555555', 400, 44)
      if (/class="[^"]*\bph\b/i.test(b.inner)) {
        elements.push({ id: studioId('e'), type: 'rect', x: 32, y, w: Math.max(80, width - 64), h: Math.max(80, Math.min(160, height - y - 90)), fill: '#e6effa', borderRadius: 10 })
        y += Math.max(80, Math.min(160, height - y - 90)) + 12
      }
      const btn = stripTags((b.inner.match(/class="[^"]*\bbtn\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|button)>/i) || [])[1] || '')
      if (btn) elements.push({ id: studioId('e'), type: 'button', x: 32, y, w: 140, h: 40, text: btn, fill: '#007ecf', color: '#ffffff', fontSize: 15, borderRadius: 8, weight: 600 })
      artboards.push({ id: studioId('b'), name, width, height, background, elements })
    }
    return normalizeDesignDoc({ version: 1, artboards })
  } catch { return null }
}
