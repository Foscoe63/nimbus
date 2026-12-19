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
  /** Optional section id (see SlidesDoc.sections) grouping this slide in the deck outline. */
  section?: string
}

/** Section metadata for the deck outline. `start` is the 0-based slide index where the section begins. */
export interface SlideSection {
  id: string
  title?: string
  description: string
  start: number
}

/** Font face entry stored in project/deck.json (`faces`). */
export interface SlidesFace {
  id: string
  role: 'head' | 'body' | string
  family: string
  stack?: string
  /** Optional remote stylesheet for a web font. */
  href?: string
  /** Optional embedded data: URL/font blob (kept self-contained). */
  blob?: string
  /** Optional design-system-relative font path. */
  designSystem?: string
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
export interface SlidesDoc {
  version: 1
  theme: SlidesTheme
  slides: SlideItem[]
  title?: string
  sections?: SlideSection[]
  faces?: SlidesFace[]
  designSystems?: string[]
}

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

/** A prototype interaction hotspot anchored on an element of the board. */
export interface DesignPrototypeLink {
  id: string
  /** Source element id on this board. */
  source: string
  /** Destination board id (for navigate/back). */
  targetBoard: string
  targetElement?: string
  action?: 'navigate' | 'back' | 'url'
  url?: string
  label?: string
}

/** A canvas page grouping artboards in the Design project. */
export interface DesignPage { id: string; name: string }

export interface DesignBoard {
  id: string
  name: string
  width: number
  height: number
  background: string
  elements: DesignEl[]
  /** Canvas page id this board belongs to. */
  page?: string
  notes?: string
  expand?: boolean
  /** Paper/background style token for the board (defaults to the background colour). */
  paper?: string
  is_interactive?: boolean
  links?: DesignPrototypeLink[]
}

export interface DesignDoc {
  version: 1
  artboards: DesignBoard[]
  title?: string
  pages?: DesignPage[]
  notes?: string
  designSystems?: string[]
}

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
    pages: [{ id: 'page-1', name: 'Page 1' }],
    notes: '',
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

function normalizeSlidesSections(raw: unknown): SlideSection[] {
  const out: SlideSection[] = []
  const seen = new Set<string>()
  const add = (idRaw: unknown, metaRaw: unknown, fallbackStart: number): void => {
    const id = asString(idRaw).trim()
    if (!id || seen.has(id)) return
    const meta = metaRaw && typeof metaRaw === 'object' ? (metaRaw as Record<string, unknown>) : {}
    const startRaw = meta.start
    const start = typeof startRaw === 'number' && Number.isFinite(startRaw) ? Math.max(0, Math.round(startRaw)) : fallbackStart
    seen.add(id)
    out.push({
      id,
      title: asString(meta.title) || undefined,
      description: asString(meta.description),
      start
    })
  }
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 60)) {
      if (!item || typeof item !== 'object') continue
      const o = item as Record<string, unknown>
      add(o.id, o, out.length)
    }
  } else if (raw && typeof raw === 'object') {
    for (const [id, meta] of Object.entries(raw as Record<string, unknown>).slice(0, 60)) add(id, meta, out.length)
  }
  return out
}

function normalizeSlidesFaces(raw: unknown): SlidesFace[] {
  if (!Array.isArray(raw)) return []
  const out: SlidesFace[] = []
  for (const item of raw.slice(0, 24)) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const family = asString(o.family).trim()
    if (!family) continue
    const role = asString(o.role, 'body') || 'body'
    out.push({
      id: asString(o.id) || role,
      role,
      family,
      stack: asString(o.stack) || undefined,
      href: asString(o.href) || undefined,
      blob: asString(o.blob) || undefined,
      designSystem: asString(o.designSystem) || undefined
    })
  }
  return out
}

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
        caption: asString(o.caption) || undefined,
        section: asString(o.section) || undefined
      })
    }
    const docTitle = asString(r.title) || title || undefined
    const sections = normalizeSlidesSections(r.sections).filter((sec) => sec.start < Math.max(1, slides.length)).slice(0, 60)
    const faces = normalizeSlidesFaces(r.faces)
    const designSystems = Array.isArray(r.designSystems) ? r.designSystems.map((x) => asString(x)).filter(Boolean).slice(0, 40) : []
    const out: SlidesDoc = { version: 1, theme, slides: slides.length ? slides : defaultSlidesDoc(title).slides }
    if (docTitle) out.title = docTitle
    if (sections.length) out.sections = sections
    if (faces.length) out.faces = faces
    if (designSystems.length) out.designSystems = designSystems
    return out
  } catch { return defaultSlidesDoc(title) }
}

/** Corner radius of an element, honouring the legacy `radius` field. */
export function elRadius(el: Pick<DesignEl, 'borderRadius' | 'radius' | 'type'>): number {
  const v = el.borderRadius ?? el.radius
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, v)
  return el.type === 'ellipse' ? 9999 : el.type === 'button' ? 8 : 0
}

function normalizePrototypeLinks(raw: unknown): DesignPrototypeLink[] {
  if (!Array.isArray(raw)) return []
  const out: DesignPrototypeLink[] = []
  for (const item of raw.slice(0, 80)) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const source = asString(o.source).trim()
    if (!source) continue
    const actionRaw = asString(o.action, 'navigate')
    const action: 'navigate' | 'back' | 'url' = actionRaw === 'back' || actionRaw === 'url' ? actionRaw : 'navigate'
    const targetBoard = asString(o.targetBoard).trim()
    const url = asString(o.url).trim()
    if (action !== 'url' && !targetBoard) continue
    if (action === 'url' && !url) continue
    out.push({
      id: asString(o.id) || studioId('l'),
      source,
      targetBoard,
      targetElement: asString(o.targetElement) || undefined,
      action,
      url: url || undefined,
      label: asString(o.label) || undefined
    })
  }
  return out
}

function normalizeDesignPages(raw: unknown, boards: Array<{ page?: string }>): DesignPage[] {
  const out: DesignPage[] = []
  const seen = new Set<string>()
  const add = (idRaw: unknown, nameRaw: unknown): void => {
    const id = asString(idRaw).trim()
    if (!id || seen.has(id)) return
    seen.add(id)
    out.push({ id, name: asString(nameRaw).trim() || id })
  }
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 60)) {
      if (!item || typeof item !== 'object') continue
      const o = item as Record<string, unknown>
      add(o.id, o.name)
    }
  }
  for (const b of boards) if (b.page) add(b.page, b.page)
  if (!out.length) out.push({ id: 'page-1', name: 'Page 1' })
  return out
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
      const links = normalizePrototypeLinks(o.links)
      artboards.push({
        id: asString(o.id) || studioId('b'),
        name: asString(o.name, 'Artboard'),
        width: Math.max(120, asNum(o.width, 560)),
        height: Math.max(120, asNum(o.height, 360)),
        background: cssColor(o.background, '#ffffff'),
        elements: els,
        page: asString(o.page) || undefined,
        notes: asString(o.notes) || undefined,
        expand: Boolean(o.expand) || undefined,
        paper: asString(o.paper) || undefined,
        is_interactive: Boolean(o.is_interactive) || undefined,
        links: links.length ? links : undefined
      })
    }
    const boards = artboards.length ? artboards : defaultDesignDoc().artboards
    const pages = normalizeDesignPages(r.pages, boards)
    const firstPage = pages[0].id
    for (const b of boards) if (!b.page || !pages.some((p) => p.id === b.page)) b.page = firstPage
    const out: DesignDoc = { version: 1, artboards: boards, pages }
    const docTitle = asString(r.title)
    if (docTitle) out.title = docTitle
    const notes = asString(r.notes)
    if (notes) out.notes = notes
    const designSystems = Array.isArray(r.designSystems) ? r.designSystems.map((x) => asString(x)).filter(Boolean).slice(0, 40) : []
    if (designSystems.length) out.designSystems = designSystems
    return out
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
  const sectionMap: Record<string, { description: string; title?: string; start: number }> = {}
  for (const sec of doc.sections || []) {
    if (!sec || !sec.id) continue
    sectionMap[sec.id] = { description: sec.description || '', title: sec.title, start: sec.start }
  }
  const slides = doc.slides.map((s, i) => {
    const layout = SLIDE_LAYOUT_VALUES.includes(s.layout) ? s.layout : 'blank'
    const cls = 'slide layout-' + layout + (i === 0 ? ' active' : '')
    const secAttr = s.section ? ' data-section="' + escAttr(s.section) + '"' : ''
    const attrs = 'id="' + escAttr(s.id) + '" class="' + cls + '" data-layout="' + layout +
      '" data-title="' + escAttr(s.title || ('Slide ' + (i + 1))) +
      '" data-notes="' + escAttr(s.notes || '') + '"' + secAttr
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
.ov-i em{font-style:normal;font-size:11px;color:var(--muted);margin-left:auto;flex:none;max-width:34%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.slide[data-section]::after{content:attr(data-section);position:absolute;left:10vw;bottom:5vh;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);opacity:.75}
@page{size:13.333in 7.5in;margin:0}
@media print{html,body{height:auto;background:var(--bg)}.deck{width:100vw;height:100vh;overflow:visible;background:var(--bg)}.slide{display:flex !important;position:relative;width:100vw;height:100vh;page-break-after:always;break-after:page;animation:none !important}.nav,#count,#bar,.notes,.overview{display:none !important}}`

  const sectionJson = JSON.stringify(sectionMap).replace(/</g, '\\u003c')
  const script = `(function(){
  var sections=${sectionJson};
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
        var secId=s.getAttribute('data-section')||'';
        var sec=sections&&secId?sections[secId]:null;
        if(sec&&(sec.title||sec.description)){var em=document.createElement('em');em.textContent=sec.title||sec.description;b.appendChild(em)}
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
  const pages: DesignPage[] = doc.pages && doc.pages.length ? doc.pages : [{ id: 'page-1', name: 'Page 1' }]
  const firstPage = pages[0].id
  const boards = doc.artboards.map((b) => {
    const els = b.elements.map(designElHtml).join('\n')
    const page = b.page || firstPage
    const hotspots = (b.links || []).map((l) => {
      const src = b.elements.find((e) => e.id === l.source)
      if (!src) return ''
      const target = l.action === 'url' ? (l.url || '') : '#board-' + l.targetBoard
      const label = l.label || (l.action === 'url' ? (l.url || '') : 'Go to ' + l.targetBoard)
      return '<a class="hotspot" href="' + escAttr(target) + '" data-link="' + escAttr(l.id) + '" data-action="' + escAttr(l.action || 'navigate') +
        '" data-target="' + escAttr(l.action === 'url' ? (l.url || '') : l.targetBoard) + '" title="' + escAttr(label) +
        '" style="position:absolute;left:' + src.x + 'px;top:' + src.y + 'px;width:' + Math.max(8, src.w) + 'px;height:' + Math.max(8, src.h) +
        'px;display:block;border:2px dashed rgba(64,190,255,.9);border-radius:6px;background:rgba(64,190,255,.14);z-index:20"></a>'
    }).join('')
    return '<div class="board" id="board-' + escAttr(b.id) + '" data-board="' + escAttr(b.id) + '" data-page="' + escAttr(page) + '"' +
      (b.is_interactive ? ' data-interactive="1"' : '') +
      ' style="width:' + b.width + 'px;height:' + b.height + 'px;background:' + cssColor(b.background, '#ffffff') + '">' +
      '<div class="lbl">' + esc(b.name) + '</div>' + els + hotspots + '</div>'
  }).join('\n')
  const pageNav = pages.length > 1
    ? '<div class="pages" role="tablist" aria-label="Pages">' + pages.map((p, i) =>
      '<button type="button" role="tab" data-page-btn="' + escAttr(p.id) + '"' + (i === 0 ? ' class="is-on" aria-selected="true"' : '') + '>' + esc(p.name) + '</button>').join('') + '</div>'
    : ''
  const script = `(function(){
  var boards=[].slice.call(document.querySelectorAll('.board'));
  var btns=[].slice.call(document.querySelectorAll('[data-page-btn]'));
  function showPage(id){
    boards.forEach(function(b){b.style.display=b.getAttribute('data-page')===id?'':'none'});
    btns.forEach(function(x){var on=x.getAttribute('data-page-btn')===id;x.classList.toggle('is-on',on);x.setAttribute('aria-selected',on?'true':'false')});
  }
  if(btns.length){
    btns.forEach(function(x){x.addEventListener('click',function(){showPage(x.getAttribute('data-page-btn'))})});
    showPage(btns[0].getAttribute('data-page-btn'));
  }
  [].forEach.call(document.querySelectorAll('.hotspot'),function(a){
    a.addEventListener('click',function(e){
      var action=a.getAttribute('data-action')||'navigate';
      var t=a.getAttribute('data-target')||'';
      if(action==='url'){if(t){e.preventDefault();window.open(t,'_blank','noopener')}return}
      if(!t)return;
      e.preventDefault();
      var el=document.getElementById('board-'+t);
      if(el){el.scrollIntoView({behavior:'smooth',block:'center',inline:'center'});el.classList.add('is-hit');setTimeout(function(){el.classList.remove('is-hit')},900)}
    });
  });
})();`
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title>\n' +
    '<style>*{box-sizing:border-box}html,body{margin:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;background:#1b1b1b;background-image:radial-gradient(#3a3a3a 1px,transparent 1px);background-size:22px 22px;color:#ececec}' +
    '.wrap{display:flex;flex-wrap:wrap;gap:52px;padding:52px;align-items:flex-start}.board{position:relative;flex:none;border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.45);color:#181818;overflow:visible}.board.is-hit{outline:3px solid rgba(64,190,255,.95);outline-offset:4px}.lbl{position:absolute;top:-26px;left:2px;right:0;color:#9a9a9a;font-size:13px;white-space:nowrap}' +
    '.el svg{display:block}.hotspot{cursor:pointer;transition:background .15s}.hotspot:hover{background:rgba(64,190,255,.28)}' +
    '.pages{position:fixed;left:14px;top:14px;display:flex;gap:6px;z-index:30;flex-wrap:wrap}.pages button{font:inherit;font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid #3a3a3a;background:#242424;color:#ddd;cursor:pointer}.pages button.is-on{background:#007ecf;border-color:#007ecf;color:#fff}' +
    '@media print{html,body{background:#fff;background-image:none;color:#000}.wrap{gap:24px;padding:24px}.board{box-shadow:none;page-break-inside:avoid}.lbl{color:#666}.pages,.hotspot{display:none!important}}</style></head><body>\n' + pageNav + '<div class="wrap">\n' + boards + '\n</div>\n<script>' + script + '</script>\n</body></html>'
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
      const rawInner = m[2]
      const asideMatch = rawInner.match(/<aside[^>]*class="[^"]*\bspeaker-notes\b[^"]*"[^>]*>([\s\S]*?)<\/aside>/i)
      const inner = rawInner.replace(/<aside[^>]*class="[^"]*\bspeaker-notes\b[^"]*"[^>]*>[\s\S]*?<\/aside>/gi, '')
      const idAttr = (attrs.match(/(?:^|\s)id="([^"]*)"/i) || [])[1] || ''
      const sectionAttr = (attrs.match(/data-section="([^"]*)"/i) || [])[1] || ''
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
      const asideNotes = asideMatch ? stripTags(asideMatch[1]) : ''
      const title = layout === 'quote' ? (quote || h1 || h2) : (h1 || h2)
      const slide: SlideItem = {
        id: idAttr ? unesc(idAttr) : studioId('s'),
        layout,
        kicker,
        title,
        body: layout === 'quote' ? quoteAttr : layout === 'image' ? '' : p,
        bullets,
        notes: notesRaw ? unesc(notesRaw) : asideNotes,
        image: imgUrl ? unesc(imgUrl) : undefined,
        caption: caption || undefined,
        section: sectionAttr ? unesc(sectionAttr) : undefined
      }
      slides.push(slide)
    }
    if (!slides.length) return null
    const sections: SlideSection[] = []
    for (let i = 0; i < slides.length; i++) {
      const secId = slides[i].section
      if (!secId || sections.some((x) => x.id === secId)) continue
      sections.push({ id: secId, title: secId, description: '', start: i })
    }
    return normalizeSlidesDoc({ version: 1, theme, slides, sections: sections.length ? sections : undefined })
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
      const boardId = unesc((b.attrs.match(/data-board="([^"]*)"/i) || [])[1] || '') || studioId('b')
      const boardPage = unesc((b.attrs.match(/data-page="([^"]*)"/i) || [])[1] || '') || undefined
      const boardInteract = /data-interactive="1"/i.test(b.attrs) || undefined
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
      if (elements.length) { artboards.push({ id: boardId, name, width, height, background, elements, page: boardPage, is_interactive: boardInteract }); continue }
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
      artboards.push({ id: boardId, name, width, height, background, elements, page: boardPage, is_interactive: boardInteract })
    }
    return normalizeDesignDoc({ version: 1, artboards })
  } catch { return null }
}

/* --------------------------- appifact project files --------------------------- */

export type AppifactKind = 'slides' | 'design'
export const APPIFACT_BUNDLE_FORMAT = 'nimbus-appifact-project'
export const APPIFACT_BUNDLE_VERSION = 1
export const SLIDES_DECK_VERSION = 5
export const DESIGN_CANVAS_VERSION = 3

const PROJECT_FILE_PATTERNS: RegExp[] = [
  /^project\/deck\.json$/,
  /^project\/deck\.css$/,
  /^project\/canvas\.json$/,
  /^project\/canvas\.css$/,
  /^project\/slides\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.html$/,
  /^project\/boards\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.dc\.html$/,
  /^project\/design-systems\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/
]

/** Normalizes a project-relative path and returns null when it is unsafe or not allowlisted. */
export function normalizeProjectFilePath(raw: string): string | null {
  const s = String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
  if (!s || s.length > 200) return null
  const segs = s.split('/')
  if (segs.some((p) => !p || p === '.' || p === '..' || p.startsWith('.'))) return null
  if (segs[0] !== 'project') return null
  const clean = segs.join('/')
  return PROJECT_FILE_PATTERNS.some((re) => re.test(clean)) ? clean : null
}

export function isAllowedProjectFile(raw: string): boolean {
  return normalizeProjectFilePath(raw) !== null
}

/** Sanitizes a model id into a safe filename/id token: no path separators and never empty. */
export function sanitizeProjectId(raw: unknown, prefix = 'item'): string {
  const base = String(raw ?? '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 60)
  const pfx = String(prefix || 'item').replace(/[^A-Za-z0-9_-]+/g, '') || 'item'
  return base || pfx
}

function safeProjectIdList(rawIds: string[], prefix: string): string[] {
  const used = new Set<string>()
  const out: string[] = []
  for (const raw of rawIds) {
    const base = sanitizeProjectId(raw, prefix)
    let id = base
    let n = 2
    while (used.has(id)) {
      const suffix = '-' + n
      id = base.slice(0, 60 - suffix.length) + suffix
      n++
    }
    used.add(id)
    out.push(id)
  }
  return out
}

function cleanProjectFileMap(input: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  for (const [rawPath, value] of Object.entries(input as Record<string, unknown>)) {
    const p = normalizeProjectFilePath(rawPath)
    if (!p || typeof value !== 'string') continue
    out[p] = value
  }
  return out
}

function rootCssVars(css: string): Record<string, string> {
  const root = (String(css || '').match(/:root\{([^}]*)\}/) || [])[1] || ''
  const vars: Record<string, string> = {}
  for (const part of root.split(';')) {
    const ci = part.indexOf(':')
    if (ci > 0) vars[part.slice(0, ci).trim()] = part.slice(ci + 1).trim()
  }
  return vars
}

function fontKeyFromFace(face: SlidesFace | undefined, fallback: SlidesFontKey): SlidesFontKey {
  if (!face) return fallback
  if (FONT_KEYS.includes(face.family as SlidesFontKey)) return face.family as SlidesFontKey
  const stack = face.stack || (FONT_KEYS.includes(face.family as SlidesFontKey) ? '' : face.family)
  const norm = (v: string): string => String(v || '').replace(/\s+/g, ' ').replace(/["']/g, "'").trim()
  for (const k of FONT_KEYS) {
    if (norm(SLIDES_FONTS[k].stack) === norm(stack) || SLIDES_FONTS[k].label.toLowerCase() === String(face.family || '').toLowerCase()) return k
  }
  return fallback
}

function facesForDoc(doc: SlidesDoc): SlidesFace[] {
  if (doc.faces && doc.faces.length) {
    return doc.faces.map((f, i) => ({ ...f, id: f.id || f.role || 'face-' + (i + 1), role: f.role || 'body', family: f.family }))
  }
  const mk = (role: 'head' | 'body', key: SlidesFontKey): SlidesFace => {
    const font = SLIDES_FONTS[key] || SLIDES_FONTS.sans
    return { id: role, role, family: key, stack: font.stack }
  }
  return [mk('head', doc.theme.fontHead || 'sans'), mk('body', doc.theme.fontBody || 'sans')]
}

/** Shared stylesheet stored at project/deck.css for the slides project format. */
export function slidesDeckCss(theme: SlidesTheme): string {
  const bg = cssColor(theme.bg, DEFAULT_SLIDES_THEME.bg)
  const fg = cssColor(theme.fg, DEFAULT_SLIDES_THEME.fg)
  const accent = cssColor(theme.accent, DEFAULT_SLIDES_THEME.accent)
  const muted = cssColor(theme.muted, DEFAULT_SLIDES_THEME.muted)
  const headStack = fontStack(theme.fontHead)
  const bodyStack = fontStack(theme.fontBody)
  return ':root{--bg:' + bg + ';--fg:' + fg + ';--accent:' + accent + ';--muted:' + muted + ';--font-head:' + headStack + ';--font-body:' + bodyStack + '}\n' +
    '*{box-sizing:border-box}\n' +
    'html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font-family:var(--font-body);-webkit-font-smoothing:antialiased}\n' +
    '.slide{position:relative;display:none;flex-direction:column;justify-content:center;padding:8vh 10vw;font-family:var(--font-body);background:var(--bg);color:var(--fg)}\n' +
    '.slide.active{display:flex}\n' +
    '.slide h1{font-family:var(--font-head);font-size:clamp(38px,5.6vw,72px);margin:0 0 18px;line-height:1.04;letter-spacing:-.02em;font-weight:700}\n' +
    '.slide h2{font-family:var(--font-head);font-size:clamp(28px,3.6vw,46px);margin:0 0 20px;line-height:1.1;letter-spacing:-.015em;font-weight:700}\n' +
    '.slide p,.slide li{font-size:clamp(17px,1.9vw,26px);line-height:1.5;color:var(--fg);opacity:.86}\n' +
    '.slide p{max-width:30em;margin:0;white-space:pre-line}\n' +
    '.kicker{display:flex;align-items:center;gap:10px;letter-spacing:.18em;text-transform:uppercase;color:var(--accent);font-size:clamp(11px,1vw,15px);font-weight:600;margin-bottom:16px;min-height:1em}\n' +
    '.kicker::before{content:"";width:26px;height:2px;border-radius:2px;background:var(--accent);flex:none}\n' +
    '.slide ul{margin:8px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:clamp(8px,1.2vh,14px)}\n' +
    '.slide li{position:relative;padding-left:30px;opacity:.9}\n' +
    '.slide li::before{content:"";position:absolute;left:4px;top:.62em;width:8px;height:8px;border-radius:2px;background:var(--accent);transform:rotate(45deg)}\n' +
    '.cols{display:grid;grid-template-columns:1fr 1fr;gap:clamp(20px,4vw,64px);align-items:start;flex:1;min-height:0;max-height:64vh}\n' +
    '.col-r{padding-left:clamp(16px,2.5vw,40px);border-left:1px solid color-mix(in srgb,var(--fg) 16%,transparent)}\n' +
    '.fig{flex:1;border-radius:18px;background:linear-gradient(135deg,#007ecf,#6d5bd0 55%,#e2607a);display:flex;align-items:flex-end;padding:22px;font-size:20px;color:#fff;min-height:38vh}\n' +
    '.cap{margin-top:14px;font-size:clamp(13px,1.2vw,18px);color:var(--muted)}\n' +
    '.quote{font-family:var(--font-head);font-size:clamp(30px,4.4vw,58px);line-height:1.16;margin:0;font-weight:600;letter-spacing:-.015em;max-width:22em}\n' +
    '.quote-attr{margin-top:28px;display:flex;align-items:center;gap:12px;font-size:clamp(15px,1.5vw,22px);color:var(--muted);white-space:pre-line}\n' +
    '.section-num{font-family:var(--font-head);font-size:clamp(13px,1.3vw,18px);letter-spacing:.22em;color:var(--muted);margin-bottom:16px;font-variant-numeric:tabular-nums}\n' +
    '.speaker-notes{display:none}\n' +
    '.slide[data-section]::after{content:attr(data-section);position:absolute;left:10vw;bottom:5vh;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);opacity:.75}\n'
}

export interface SlidesDeckJson {
  v: number
  format: { v: number; shared: string[] }
  title: string
  theme: { bg: string; fg: string; accent: string; muted: string }
  order: string[]
  sections: Record<string, { description: string; title?: string; start: number }>
  faces: SlidesFace[]
  designSystems: string[]
}

/** Serializes a SlidesDoc into project files: project/deck.json, project/deck.css and project/slides/<id>.html. */
export function slidesToProjectFiles(doc: SlidesDoc, title = ''): Record<string, string> {
  const norm = normalizeSlidesDoc(doc, title || doc?.title || '')
  const deckTitle = String(title || doc?.title || norm.title || 'Untitled deck')
  const slideIds = safeProjectIdList(norm.slides.map((s) => s.id), 'slide')
  const sectionIds = safeProjectIdList((norm.sections || []).map((s) => s.id), 'section')
  const sectionMap = new Map<string, string>()
  const sections: SlidesDeckJson['sections'] = {}
  ;(norm.sections || []).forEach((sec, i) => {
    const sid = sectionIds[i]
    sectionMap.set(sec.id, sid)
    const start = Math.max(0, Math.min(Math.max(0, norm.slides.length - 1), Math.round(sec.start || 0)))
    sections[sid] = { description: sec.description || '', ...(sec.title ? { title: sec.title } : {}), start }
  })
  const files: Record<string, string> = {}
  const order: string[] = []
  norm.slides.forEach((s, i) => {
    const sid = slideIds[i]
    const layout = SLIDE_LAYOUT_VALUES.includes(s.layout) ? s.layout : 'blank'
    const safeSection = s.section ? (sectionMap.get(s.section) || sanitizeProjectId(s.section, 'section')) : ''
    const attrs = 'id="' + escAttr(sid) + '" class="slide layout-' + layout + '" data-layout="' + layout +
      '" data-title="' + escAttr(s.title || ('Slide ' + (i + 1))) + '" data-notes="' + escAttr(s.notes || '') + '"' +
      (safeSection ? ' data-section="' + escAttr(safeSection) + '"' : '')
    const fragment = '<section ' + attrs + '>' + slideInner({ ...s, layout }, i) +
      '<aside class="speaker-notes" hidden>' + esc(s.notes || '') + '</aside></section>'
    order.push(sid)
    files['project/slides/' + sid + '.html'] = fragment
  })
  const deck: SlidesDeckJson = {
    v: SLIDES_DECK_VERSION,
    format: { v: SLIDES_DECK_VERSION, shared: ['project/deck.css'] },
    title: deckTitle,
    theme: { bg: norm.theme.bg, fg: norm.theme.fg, accent: norm.theme.accent, muted: norm.theme.muted },
    order,
    sections,
    faces: facesForDoc(norm),
    designSystems: norm.designSystems || []
  }
  files['project/deck.json'] = JSON.stringify(deck, null, 2)
  files['project/deck.css'] = slidesDeckCss(norm.theme)
  return files
}

/** Rebuilds a SlidesDoc from project files (inverse of slidesToProjectFiles). */
export function slidesFromProjectFiles(input: Record<string, string>, fallbackTitle = ''): SlidesDoc {
  const files = cleanProjectFileMap(input)
  const deckRaw = files['project/deck.json']
  let deck: Record<string, unknown> | null = null
  if (deckRaw) {
    try {
      const j = JSON.parse(deckRaw)
      if (j && typeof j === 'object' && !Array.isArray(j)) deck = j as Record<string, unknown>
    } catch { deck = null }
  }
  const cssVars = rootCssVars(files['project/deck.css'] || '')
  const themeIn = (deck && deck.theme && typeof deck.theme === 'object' ? deck.theme : {}) as Record<string, unknown>
  const faces = normalizeSlidesFaces(deck?.faces)
  const headFace = faces.find((f) => f.role === 'head') || faces[0]
  const bodyFace = faces.find((f) => f.role === 'body') || (faces.length > 1 ? faces[faces.length - 1] : faces[0])
  const theme: SlidesTheme = {
    bg: cssColor(themeIn.bg || cssVars['--bg'], DEFAULT_SLIDES_THEME.bg),
    fg: cssColor(themeIn.fg || cssVars['--fg'], DEFAULT_SLIDES_THEME.fg),
    accent: cssColor(themeIn.accent || cssVars['--accent'], DEFAULT_SLIDES_THEME.accent),
    muted: cssColor(themeIn.muted || cssVars['--muted'], DEFAULT_SLIDES_THEME.muted),
    fontHead: headFace ? fontKeyFromFace(headFace, DEFAULT_SLIDES_THEME.fontHead) : fontKeyFromStack(cssVars['--font-head'] || ''),
    fontBody: bodyFace ? fontKeyFromFace(bodyFace, DEFAULT_SLIDES_THEME.fontBody) : fontKeyFromStack(cssVars['--font-body'] || '')
  }
  const title = asString(deck?.title) || fallbackTitle
  const slideFiles = Object.keys(files).filter((p) => /^project\/slides\/[^/]+\.html$/.test(p))
  const idFromPath = (p: string): string => p.slice('project/slides/'.length, -'.html'.length)
  const orderRaw = deck && Array.isArray(deck.order) ? (deck.order as unknown[]).map((x) => asString(x)).filter(Boolean) : []
  const order = orderRaw.length ? orderRaw : slideFiles.map(idFromPath).sort()
  const slides: SlideItem[] = []
  const seen = new Set<string>()
  const readSlide = (rawId: string, html?: string): void => {
    const sid = sanitizeProjectId(rawId, 'slide')
    if (seen.has(sid)) return
    const fileHtml = html ?? files['project/slides/' + rawId + '.html'] ?? files['project/slides/' + sid + '.html']
    if (typeof fileHtml !== 'string') return
    const parsed = parseSlidesHtml(fileHtml)
    const slide: SlideItem = parsed?.slides[0] || { id: sid, layout: 'blank', kicker: '', title: rawId, body: '', bullets: [], notes: '' }
    slide.id = sid
    slides.push(slide)
    seen.add(sid)
  }
  for (const id of order) readSlide(id)
  for (const p of slideFiles.sort()) readSlide(idFromPath(p), files[p])
  if (!slides.length) return defaultSlidesDoc(fallbackTitle || title)
  const sections = normalizeSlidesSections(deck?.sections)
  const designSystems = deck && Array.isArray(deck.designSystems) ? (deck.designSystems as unknown[]).map((x) => asString(x)).filter(Boolean).slice(0, 40) : []
  return normalizeSlidesDoc({
    version: 1,
    theme,
    slides,
    title: title || undefined,
    sections: sections.length ? sections : undefined,
    faces: faces.length ? faces : undefined,
    designSystems: designSystems.length ? designSystems : undefined
  }, title || fallbackTitle)
}

export interface DesignCanvasBoardMeta {
  file: string
  x: number
  y: number
  w: number
  h: number
  title: string
  page: string
  notes?: string
  expand?: boolean
  paper?: string
  is_interactive?: boolean
  background?: string
  links?: DesignPrototypeLink[]
}

export interface DesignCanvasJson {
  v: number
  format: { v: number; shared: string[] }
  title: string
  pages: DesignPage[]
  order: string[]
  boards: Record<string, DesignCanvasBoardMeta>
  notes: string
  designSystems: string[]
}

/** Shared stylesheet stored at project/canvas.css for the design project format. */
export function designCanvasCss(): string {
  return '*{box-sizing:border-box}\n' +
    'html,body{margin:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#1b1b1b;color:#ececec}\n' +
    '.wrap{display:flex;flex-wrap:wrap;gap:52px;padding:52px;align-items:flex-start}\n' +
    '.board,.dc-board{position:relative;flex:none;border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.45);color:#181818;overflow:visible}\n' +
    '.lbl{position:absolute;top:-26px;left:2px;right:0;color:#9a9a9a;font-size:13px;white-space:nowrap}\n' +
    '.el svg{display:block}\n' +
    '.hotspot{cursor:pointer;transition:background .15s}\n' +
    '.hotspot:hover{background:rgba(64,190,255,.28)}\n'
}

function designBoardFragment(b: DesignBoard, sid: string, pageId?: string): string {
  const els = b.elements.map(designElHtml).join('\n')
  return '<div class="board dc-board" id="board-' + escAttr(sid) + '" data-board="' + escAttr(sid) + '"' +
    (pageId ? ' data-page="' + escAttr(pageId) + '"' : '') +
    (b.is_interactive ? ' data-interactive="1"' : '') +
    ' style="width:' + b.width + 'px;height:' + b.height + 'px;background:' + cssColor(b.background, '#ffffff') + '">' +
    '<div class="lbl">' + esc(b.name) + '</div>\n' + els + '\n</div>'
}

/** Serializes a DesignDoc into project files: project/canvas.json, project/canvas.css and project/boards/<id>.dc.html. */
export function designToProjectFiles(doc: DesignDoc, title = ''): Record<string, string> {
  const norm = normalizeDesignDoc(doc)
  const canvasTitle = String(title || doc?.title || norm.title || 'Untitled design')
  const pages = norm.pages && norm.pages.length ? norm.pages : [{ id: 'page-1', name: 'Page 1' }]
  const pageIds = safeProjectIdList(pages.map((p) => p.id), 'page')
  const pageMap = new Map<string, string>()
  pages.forEach((p, i) => { if (!pageMap.has(p.id)) pageMap.set(p.id, pageIds[i]) })
  const safePages: DesignPage[] = pages.map((p, i) => ({ id: pageIds[i], name: p.name || pageIds[i] }))
  const boardIds = safeProjectIdList(norm.artboards.map((b) => b.id), 'board')
  const boardMap = new Map<string, string>()
  norm.artboards.forEach((b, i) => { if (!boardMap.has(b.id)) boardMap.set(b.id, boardIds[i]) })
  const files: Record<string, string> = {}
  const order: string[] = []
  const boards: Record<string, DesignCanvasBoardMeta> = {}
  norm.artboards.forEach((b, i) => {
    const sid = boardIds[i]
    const pageId = pageMap.get(b.page || '') || safePages[0].id
    const links = (b.links || []).map((l, li) => ({
      id: l.id || 'link-' + (li + 1),
      source: l.source,
      targetBoard: l.action === 'url' ? '' : (boardMap.get(l.targetBoard) || sanitizeProjectId(l.targetBoard, 'board')),
      targetElement: l.targetElement,
      action: l.action || 'navigate',
      url: l.url,
      label: l.label
    }))
    const meta: DesignCanvasBoardMeta = {
      file: 'project/boards/' + sid + '.dc.html',
      x: (i % 3) * 640,
      y: Math.floor(i / 3) * 560,
      w: b.width,
      h: b.height,
      title: b.name,
      page: pageId,
      notes: b.notes || '',
      expand: Boolean(b.expand),
      paper: b.paper || '',
      is_interactive: Boolean(b.is_interactive),
      background: b.background,
      links
    }
    order.push(sid)
    boards[sid] = meta
    files[meta.file] = designBoardFragment({ ...b, page: pageId }, sid, pageId)
  })
  const canvas: DesignCanvasJson = {
    v: DESIGN_CANVAS_VERSION,
    format: { v: DESIGN_CANVAS_VERSION, shared: ['project/canvas.css'] },
    title: canvasTitle,
    pages: safePages,
    order,
    boards,
    notes: norm.notes || '',
    designSystems: norm.designSystems || []
  }
  files['project/canvas.json'] = JSON.stringify(canvas, null, 2)
  files['project/canvas.css'] = designCanvasCss()
  return files
}

/** Rebuilds a DesignDoc from project files (inverse of designToProjectFiles). */
export function designFromProjectFiles(input: Record<string, string>, fallbackTitle = ''): DesignDoc {
  const files = cleanProjectFileMap(input)
  const canvasRaw = files['project/canvas.json']
  let canvas: Record<string, unknown> | null = null
  if (canvasRaw) {
    try {
      const j = JSON.parse(canvasRaw)
      if (j && typeof j === 'object' && !Array.isArray(j)) canvas = j as Record<string, unknown>
    } catch { canvas = null }
  }
  const title = asString(canvas?.title) || fallbackTitle
  const metaBoards = (canvas && canvas.boards && typeof canvas.boards === 'object' && !Array.isArray(canvas.boards) ? canvas.boards : {}) as Record<string, unknown>
  const boardFiles = Object.keys(files).filter((p) => /^project\/boards\/[^/]+\.dc\.html$/.test(p))
  const idFromPath = (p: string): string => p.slice('project/boards/'.length, -'.dc.html'.length)
  const orderRaw = canvas && Array.isArray(canvas.order) ? (canvas.order as unknown[]).map((x) => asString(x)).filter(Boolean) : []
  const order = orderRaw.length ? orderRaw : boardFiles.map(idFromPath).sort()
  const artboards: DesignBoard[] = []
  const seen = new Set<string>()
  const readBoard = (rawId: string, html?: string): void => {
    const sid = sanitizeProjectId(rawId, 'board')
    if (seen.has(sid)) return
    const metaRaw = metaBoards[rawId] ?? metaBoards[sid]
    const meta = metaRaw && typeof metaRaw === 'object' ? (metaRaw as Record<string, unknown>) : null
    const fileRel = meta ? (normalizeProjectFilePath(asString(meta.file)) || null) : null
    const fileHtml = html ?? (fileRel ? files[fileRel] : undefined) ?? files['project/boards/' + rawId + '.dc.html'] ?? files['project/boards/' + sid + '.dc.html']
    if (typeof fileHtml !== 'string' && !meta) return
    let parsedBoard: DesignBoard | null = null
    if (typeof fileHtml === 'string') {
      const parsed = parseDesignHtml(fileHtml)
      parsedBoard = parsed?.artboards[0] || null
    }
    const m = meta || {}
    const width = Math.max(120, asNum(m.w, parsedBoard?.width ?? 560))
    const height = Math.max(120, asNum(m.h, parsedBoard?.height ?? 360))
    const background = cssColor(asString(m.background) || asString(m.paper) || parsedBoard?.background, '#ffffff')
    const links = normalizePrototypeLinks(m.links)
    artboards.push({
      id: sid,
      name: asString(m.title, parsedBoard?.name || 'Artboard'),
      width,
      height,
      background,
      elements: parsedBoard ? parsedBoard.elements : [],
      page: asString(m.page) || parsedBoard?.page || undefined,
      notes: asString(m.notes) || undefined,
      expand: Boolean(m.expand) || undefined,
      paper: asString(m.paper) || undefined,
      is_interactive: Boolean(m.is_interactive) || parsedBoard?.is_interactive || undefined,
      links: links.length ? links : (parsedBoard?.links || undefined)
    })
    seen.add(sid)
  }
  for (const id of order) readBoard(id)
  for (const p of boardFiles.sort()) readBoard(idFromPath(p), files[p])
  const pages = normalizeDesignPages(canvas?.pages, artboards)
  const designSystems = canvas && Array.isArray(canvas.designSystems) ? (canvas.designSystems as unknown[]).map((x) => asString(x)).filter(Boolean).slice(0, 40) : []
  if (!artboards.length) return defaultDesignDoc()
  return normalizeDesignDoc({
    version: 1,
    title: title || undefined,
    pages,
    notes: asString(canvas?.notes) || undefined,
    designSystems: designSystems.length ? designSystems : undefined,
    artboards
  })
}

export interface ProjectManifest {
  format: typeof APPIFACT_BUNDLE_FORMAT
  version: number
  kind: AppifactKind
  title: string
  entry: string
  files: string[]
}

export interface ProjectBundle {
  format: typeof APPIFACT_BUNDLE_FORMAT
  version: number
  kind: AppifactKind
  title: string
  manifest: ProjectManifest
  files: Record<string, string>
}

export interface ParsedProjectFiles {
  kind: AppifactKind
  title: string
  doc: SlidesDoc | DesignDoc
  files: Record<string, string>
}

export function detectProjectKind(input: Record<string, string>): AppifactKind | null {
  const files = cleanProjectFileMap(input)
  if (files['project/deck.json'] || Object.keys(files).some((p) => p.startsWith('project/slides/'))) return 'slides'
  if (files['project/canvas.json'] || Object.keys(files).some((p) => p.startsWith('project/boards/'))) return 'design'
  return null
}

/** Descriptor for a project (used in the exported bundle and persisted artifact project folder). */
export function projectManifest(kind: AppifactKind, title: string, files: Record<string, string>): ProjectManifest {
  const clean = cleanProjectFileMap(files)
  return {
    format: APPIFACT_BUNDLE_FORMAT,
    version: APPIFACT_BUNDLE_VERSION,
    kind,
    title: title || 'Untitled project',
    entry: kind === 'slides' ? 'project/deck.json' : 'project/canvas.json',
    files: Object.keys(clean).sort()
  }
}

/** Renders project files for either kind. */
export function renderProjectFiles(kind: AppifactKind, doc: SlidesDoc | DesignDoc, title = ''): Record<string, string> {
  if (kind === 'slides') return slidesToProjectFiles(doc as SlidesDoc, title)
  return designToProjectFiles(doc as DesignDoc, title)
}

function projectTitleFromFiles(kind: AppifactKind, files: Record<string, string>): string {
  const entry = files[kind === 'slides' ? 'project/deck.json' : 'project/canvas.json']
  if (!entry) return ''
  try {
    const j = JSON.parse(entry) as Record<string, unknown>
    return asString(j.title)
  } catch { return '' }
}

/** Parses project files back into a Studio document (kind is detected when omitted). */
export function parseProjectFiles(input: Record<string, string>, kind?: AppifactKind): ParsedProjectFiles | null {
  const files = cleanProjectFileMap(input)
  const k = kind || detectProjectKind(files)
  if (!k) return null
  const validJsonObject = (text: string | undefined): boolean => {
    if (!text) return false
    try {
      const j = JSON.parse(text)
      return !!j && typeof j === 'object' && !Array.isArray(j)
    } catch { return false }
  }
  if (k === 'slides') {
    const hasSlides = Object.keys(files).some((p) => p.startsWith('project/slides/'))
    if (!hasSlides && !validJsonObject(files['project/deck.json'])) return null
  }
  if (k === 'design') {
    const hasBoards = Object.keys(files).some((p) => p.startsWith('project/boards/'))
    if (!hasBoards && !validJsonObject(files['project/canvas.json'])) return null
  }
  const title = projectTitleFromFiles(k, files)
  const doc = k === 'slides' ? slidesFromProjectFiles(files, title) : designFromProjectFiles(files, title)
  return { kind: k, title, doc, files }
}

/** Builds a portable bundle object {format:'nimbus-appifact-project', kind, files}. */
export function buildProjectBundle(kind: AppifactKind, doc: SlidesDoc | DesignDoc, title = ''): ProjectBundle {
  const files = renderProjectFiles(kind, doc, title)
  const bundleTitle = title || doc?.title || 'Untitled project'
  return {
    format: APPIFACT_BUNDLE_FORMAT,
    version: APPIFACT_BUNDLE_VERSION,
    kind,
    title: bundleTitle,
    manifest: projectManifest(kind, bundleTitle, files),
    files
  }
}

export function exportProjectBundle(kind: AppifactKind, doc: SlidesDoc | DesignDoc, title = ''): string {
  return JSON.stringify(buildProjectBundle(kind, doc, title), null, 2)
}

export interface ImportedProjectBundle {
  kind: AppifactKind
  title: string
  doc: SlidesDoc | DesignDoc
  files: Record<string, string>
  manifest: ProjectManifest
}

/** Parses a .nimbus-project.json bundle (string or already-parsed object) back into a Studio document. */
export function importProjectBundle(raw: unknown): ImportedProjectBundle | null {
  try {
    let obj: unknown = raw
    if (typeof raw === 'string') obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
    const o = obj as Record<string, unknown>
    if (asString(o.format) !== APPIFACT_BUNDLE_FORMAT) return null
    const kindRaw = asString(o.kind)
    if (kindRaw !== 'slides' && kindRaw !== 'design') return null
    const kind: AppifactKind = kindRaw
    const files = cleanProjectFileMap(o.files)
    const parsed = parseProjectFiles(files, kind)
    if (!parsed) return null
    const manifest = projectManifest(kind, parsed.title || asString(o.title), parsed.files)
    return { kind, title: parsed.title || asString(o.title), doc: parsed.doc, files: parsed.files, manifest }
  } catch { return null }
}
