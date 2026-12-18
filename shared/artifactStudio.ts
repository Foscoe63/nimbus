// Artifact Studio model + HTML renderers (pure: shared by renderer, main export and tests).
// Editors keep a slides.json / design.json sidecar next to index.html and regenerate a
// self-contained index.html from it so previews, Browser pane and exports stay in sync.

export interface SlideItem {
  id: string
  layout: 'title' | 'bullets' | 'image' | 'blank'
  kicker: string
  title: string
  body: string
  bullets: string[]
  notes: string
  image?: string
  caption?: string
}

export interface SlidesTheme { bg: string; fg: string; accent: string; muted: string }
export interface SlidesDoc { version: 1; theme: SlidesTheme; slides: SlideItem[] }

export type DesignElType = 'text' | 'rect' | 'ellipse' | 'button' | 'image'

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
  radius?: number
  weight?: number
  image?: string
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

export const DEFAULT_SLIDES_THEME: SlidesTheme = { bg: '#111111', fg: '#f5f2ec', accent: '#007ecf', muted: '#a39d91' }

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

export function defaultDesignDoc(): DesignDoc {
  return {
    version: 1,
    artboards: [
      {
        id: studioId('b'), name: 'Desktop — 560px', width: 560, height: 360, background: '#ffffff',
        elements: [
          { id: studioId('e'), type: 'button', x: 34, y: 30, w: 72, h: 26, text: 'Badge', fill: '#f1f3f5', color: '#666666', fontSize: 13, radius: 13, weight: 500 },
          { id: studioId('e'), type: 'text', x: 34, y: 68, w: 470, h: 44, text: 'Headline goes here', fontSize: 34, color: '#181818', weight: 700 },
          { id: studioId('e'), type: 'text', x: 34, y: 116, w: 470, h: 48, text: 'Supporting text for the first artboard. Click any text to edit it.', fontSize: 16, color: '#555555', weight: 400 },
          { id: studioId('e'), type: 'rect', x: 34, y: 176, w: 492, h: 110, fill: '#e6effa', radius: 10 },
          { id: studioId('e'), type: 'button', x: 34, y: 300, w: 140, h: 40, text: 'Primary action', fill: '#007ecf', color: '#ffffff', fontSize: 15, radius: 8, weight: 600 }
        ]
      },
      {
        id: studioId('b'), name: 'Mobile — 300px', width: 300, height: 520, background: '#ffffff',
        elements: [
          { id: studioId('e'), type: 'button', x: 26, y: 30, w: 66, h: 24, text: 'Badge', fill: '#f1f3f5', color: '#666666', fontSize: 12, radius: 12, weight: 500 },
          { id: studioId('e'), type: 'text', x: 26, y: 66, w: 248, h: 66, text: 'Headline goes here', fontSize: 26, color: '#181818', weight: 700 },
          { id: studioId('e'), type: 'text', x: 26, y: 136, w: 248, h: 52, text: 'Supporting text for the mobile artboard.', fontSize: 14, color: '#555555', weight: 400 },
          { id: studioId('e'), type: 'rect', x: 26, y: 200, w: 248, h: 170, fill: '#e6effa', radius: 10 },
          { id: studioId('e'), type: 'button', x: 26, y: 400, w: 136, h: 38, text: 'Primary action', fill: '#007ecf', color: '#ffffff', fontSize: 14, radius: 8, weight: 600 }
        ]
      }
    ]
  }
}

/* ----------------------------- normalisation ----------------------------- */

function asString(v: unknown, fallback = ''): string { return typeof v === 'string' ? v : fallback }
function asNum(v: unknown, fallback: number): number { return typeof v === 'number' && Number.isFinite(v) ? v : fallback }

export function normalizeSlidesDoc(raw: unknown, title = ''): SlidesDoc {
  try {
    if (!raw || typeof raw !== 'object') return defaultSlidesDoc(title)
    const r = raw as Record<string, unknown>
    const th = (r.theme && typeof r.theme === 'object' ? r.theme : {}) as Record<string, unknown>
    const theme: SlidesTheme = {
      bg: asString(th.bg, DEFAULT_SLIDES_THEME.bg) || DEFAULT_SLIDES_THEME.bg,
      fg: asString(th.fg, DEFAULT_SLIDES_THEME.fg) || DEFAULT_SLIDES_THEME.fg,
      accent: asString(th.accent, DEFAULT_SLIDES_THEME.accent) || DEFAULT_SLIDES_THEME.accent,
      muted: asString(th.muted, DEFAULT_SLIDES_THEME.muted) || DEFAULT_SLIDES_THEME.muted
    }
    const arr = Array.isArray(r.slides) ? r.slides : []
    const slides: SlideItem[] = []
    for (const s of arr.slice(0, 80)) {
      if (!s || typeof s !== 'object') continue
      const o = s as Record<string, unknown>
      const layoutRaw = asString(o.layout, 'blank')
      const layout: SlideItem['layout'] = layoutRaw === 'title' || layoutRaw === 'bullets' || layoutRaw === 'image' ? layoutRaw : 'blank'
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

export function normalizeDesignDoc(raw: unknown): DesignDoc {
  try {
    if (!raw || typeof raw !== 'object') return defaultDesignDoc()
    const r = raw as Record<string, unknown>
    const arr = Array.isArray(r.artboards) ? r.artboards : []
    const artboards: DesignBoard[] = []
    const types: DesignElType[] = ['text', 'rect', 'ellipse', 'button', 'image']
    for (const b of arr.slice(0, 40)) {
      if (!b || typeof b !== 'object') continue
      const o = b as Record<string, unknown>
      const els: DesignEl[] = []
      for (const e of (Array.isArray(o.elements) ? o.elements : []).slice(0, 400)) {
        if (!e || typeof e !== 'object') continue
        const q = e as Record<string, unknown>
        const type = types.includes(q.type as DesignElType) ? (q.type as DesignElType) : 'rect'
        els.push({
          id: asString(q.id) || studioId('e'),
          type,
          x: asNum(q.x, 0), y: asNum(q.y, 0), w: Math.max(1, asNum(q.w, 100)), h: Math.max(1, asNum(q.h, 40)),
          text: asString(q.text), fontSize: asNum(q.fontSize, 16), color: asString(q.color, '#181818'),
          fill: asString(q.fill, type === 'button' ? '#007ecf' : '#e6effa'), radius: asNum(q.radius, type === 'ellipse' ? 9999 : type === 'button' ? 8 : 0),
          weight: asNum(q.weight, type === 'text' ? 400 : 600), image: asString(q.image) || undefined
        })
      }
      artboards.push({
        id: asString(o.id) || studioId('b'),
        name: asString(o.name, 'Artboard'),
        width: Math.max(120, asNum(o.width, 560)),
        height: Math.max(120, asNum(o.height, 360)),
        background: asString(o.background, '#ffffff') || '#ffffff',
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

/* ----------------------------- slide renderer ----------------------------- */

export function renderSlidesHtml(doc: SlidesDoc, title: string): string {
  const th = doc.theme
  const slides = doc.slides.map((s, i) => {
    const kicker = s.kicker ? '<div class="kicker">' + esc(s.kicker) + '</div>' : ''
    let inner = ''
    if (s.layout === 'title') {
      inner = kicker + '<h1>' + esc(s.title) + '</h1>' + (s.body ? '<p>' + esc(s.body) + '</p>' : '')
    } else if (s.layout === 'bullets') {
      inner = '<h2>' + esc(s.title) + '</h2>' + (s.body ? '<p>' + esc(s.body) + '</p>' : '') +
        '<ul>' + s.bullets.map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul>'
    } else if (s.layout === 'image') {
      const fig = s.image
        ? '<div class="fig" style="background:#000 url(&quot;' + escAttr(s.image) + '&quot;) center/cover no-repeat"></div>'
        : '<div class="fig">Image placeholder — choose an image in the editor</div>'
      inner = (s.title ? '<h2>' + esc(s.title) + '</h2>' : '') + fig + (s.caption ? '<div class="cap">' + esc(s.caption) + '</div>' : '')
    } else {
      inner = kicker + (s.title ? '<h1>' + esc(s.title) + '</h1>' : '') + (s.body ? '<p>' + esc(s.body) + '</p>' : '')
    }
    return '<section class="slide' + (i === 0 ? ' active' : '') + '">' + inner + '</section>'
  }).join('\n')
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title>\n' +
    '<style>:root{--bg:' + esc(th.bg) + ';--fg:' + esc(th.fg) + ';--accent:' + esc(th.accent) + ';--muted:' + esc(th.muted) + '}' +
    '*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif}' +
    '.deck{position:relative;width:100vw;height:100vh;overflow:hidden}.slide{position:absolute;inset:0;display:none;flex-direction:column;justify-content:center;padding:8vh 10vw}.slide.active{display:flex}' +
    '.slide h1{font-size:64px;margin:0 0 16px;line-height:1.05}.slide h2{font-size:42px;margin:0 0 18px}.slide p,.slide li{font-size:26px;line-height:1.5;color:var(--fg);opacity:.86}' +
    '.fig{flex:1;border-radius:18px;background:linear-gradient(135deg,#007ecf,#6d5bd0 55%,#e2607a);display:flex;align-items:flex-end;padding:22px;font-size:20px;color:#fff;min-height:38vh}' +
    '.cap{margin-top:14px;font-size:18px;color:var(--muted)}.nav{position:fixed;right:18px;bottom:16px;display:flex;gap:8px;z-index:5}' +
    'button{background:#2a2a2a;color:#eee;border:1px solid #444;border-radius:999px;padding:9px 16px;font-size:15px;cursor:pointer}button:hover{background:#383838}' +
    '#bar{position:fixed;left:0;bottom:0;height:5px;background:var(--accent);transition:width .25s}#count{position:fixed;left:18px;bottom:16px;color:var(--muted);font-size:14px;z-index:5}' +
    '.kicker{letter-spacing:.18em;text-transform:uppercase;color:var(--accent);font-size:15px;margin-bottom:14px;min-height:1em}' +
    '@page{size:13.333in 7.5in;margin:0}@media print{html,body{height:auto}.deck{width:100vw;height:100vh;overflow:visible}.slide{display:flex !important;position:relative;width:100vw;height:100vh;page-break-after:always;break-after:page}.nav,#count,#bar{display:none !important}}</style></head><body>\n' +
    '<div class="deck" id="deck">\n' + slides + '\n</div><div id="count"></div><div class="nav"><button id="prev">&#8592; Prev</button><button id="next">Next &#8594;</button></div><div id="bar"></div>\n' +
    '<script>var slides=[].slice.call(document.querySelectorAll(\'.slide\')),i=0;function show(n){if(!slides.length)return;i=Math.max(0,Math.min(slides.length-1,n));slides.forEach(function(s,j){s.classList.toggle(\'active\',j===i)});document.getElementById(\'count\').textContent=(i+1)+\' / \'+slides.length;document.getElementById(\'bar\').style.width=((i+1)/slides.length*100)+\'%\'}document.getElementById(\'next\').onclick=function(){show(i+1)};document.getElementById(\'prev\').onclick=function(){show(i-1)};document.addEventListener(\'keydown\',function(e){if(e.key===\'ArrowRight\'||e.key===\' \'){show(i+1)}else if(e.key===\'ArrowLeft\'){show(i-1)}else if(e.key===\'Home\'){show(0)}else if(e.key===\'End\'){show(slides.length-1)}});show(0);</script>\n' +
    '</body></html>'
}

/* ----------------------------- design renderer ----------------------------- */

export function renderDesignHtml(doc: DesignDoc, title: string): string {
  const boards = doc.artboards.map((b) => {
    const els = b.elements.map((e) => {
      const base = 'position:absolute;left:' + e.x + 'px;top:' + e.y + 'px;width:' + e.w + 'px;height:' + e.h + 'px;box-sizing:border-box;'
      if (e.type === 'image' && e.image) {
        return '<img class="el" data-el="' + escAttr(e.id) + '" alt="" src="' + escAttr(e.image) + '" style="' + base + 'object-fit:cover;border-radius:' + (e.radius || 0) + 'px">'
      }
      if (e.type === 'rect') return '<div class="el" data-el="' + escAttr(e.id) + '" style="' + base + 'background:' + esc(e.fill || '#e6effa') + ';border-radius:' + (e.radius || 0) + 'px"></div>'
      if (e.type === 'ellipse') return '<div class="el" data-el="' + escAttr(e.id) + '" style="' + base + 'background:' + esc(e.fill || '#e6effa') + ';border-radius:9999px"></div>'
      if (e.type === 'button') {
        return '<div class="el" data-el="' + escAttr(e.id) + '" style="' + base + 'display:flex;align-items:center;justify-content:center;text-align:center;background:' + esc(e.fill || '#007ecf') + ';color:' + esc(e.color || '#ffffff') + ';font-size:' + (e.fontSize || 15) + 'px;font-weight:' + (e.weight || 600) + ';border-radius:' + (e.radius ?? 8) + 'px;padding:0 10px;overflow:hidden">' + esc(e.text || 'Button') + '</div>'
      }
      return '<div class="el" data-el="' + escAttr(e.id) + '" style="' + base + 'color:' + esc(e.color || '#181818') + ';font-size:' + (e.fontSize || 16) + 'px;font-weight:' + (e.weight || 400) + ';line-height:1.25;white-space:pre-wrap;overflow:hidden">' + esc(e.text || '') + '</div>'
    }).join('\n')
    return '<div class="board" data-board="' + escAttr(b.id) + '" style="width:' + b.width + 'px;height:' + b.height + 'px;background:' + esc(b.background) + '">' +
      '<div class="lbl">' + esc(b.name) + '</div>' + els + '</div>'
  }).join('\n')
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title>\n' +
    '<style>*{box-sizing:border-box}html,body{margin:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;background:#1b1b1b;background-image:radial-gradient(#3a3a3a 1px,transparent 1px);background-size:22px 22px;color:#ececec}' +
    '.wrap{display:flex;flex-wrap:wrap;gap:52px;padding:52px;align-items:flex-start}.board{position:relative;flex:none;border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.45);color:#181818;overflow:visible}.lbl{position:absolute;top:-26px;left:2px;right:0;color:#9a9a9a;font-size:13px;white-space:nowrap}' +
    '@media print{html,body{background:#fff;background-image:none;color:#000}.wrap{gap:24px;padding:24px}.board{box-shadow:none;page-break-inside:avoid}.lbl{color:#666}}</style></head><body>\n<div class="wrap">\n' + boards + '\n</div></body></html>'
}

/* ----------------------------- HTML -> model fallbacks ----------------------------- */

export function parseSlidesHtml(html: string): SlidesDoc | null {
  try {
    const sections = Array.from(String(html || '').matchAll(/<section[^>]*class="[^"]*\bslide\b[^"]*"[^>]*>([\s\S]*?)<\/section>/gi)).map((m) => m[1])
    if (!sections.length) return null
    const slides: SlideItem[] = []
    for (const inner of sections.slice(0, 80)) {
      const kicker = stripTags((inner.match(/class="[^"]*\bkicker\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i) || [])[1] || '')
      const h1 = stripTags((inner.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '')
      const h2 = stripTags((inner.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || '')
      const bullets = Array.from(inner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)).map((m) => stripTags(m[1])).filter((b) => b.length > 0)
      const p = stripTags((inner.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '')
      const caption = stripTags((inner.match(/class="[^"]*\bcap\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '')
      const hasFig = /class="[^"]*\bfig\b/i.test(inner)
      let layout: SlideItem['layout'] = 'blank'
      if (hasFig) layout = 'image'
      else if (bullets.length) layout = 'bullets'
      else if (h1 && !h2) layout = 'title'
      slides.push({
        id: studioId('s'), layout, kicker,
        title: h1 || h2 || '',
        body: layout === 'bullets' ? '' : p,
        bullets,
        notes: '',
        caption: caption || undefined
      })
    }
    return { version: 1, theme: { ...DEFAULT_SLIDES_THEME }, slides }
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
      for (const em of b.inner.matchAll(/<div[^>]*class="el"[^>]*style="([^"]*)"[^>]*>([\s\S]*?)<\/div>/gi)) {
        const sm = cssMap(em[1])
        const fill = sm['background'] || sm['background-color']
        const text = stripTags(em[2])
        let type: DesignElType = 'text'
        if (fill && !sm['color']) type = 'rect'
        else if (sm['display'] === 'flex') type = 'button'
        elements.push({
          id: studioId('e'), type,
          x: px(sm['left'], 0), y: px(sm['top'], 0), w: Math.max(1, px(sm['width'], 100)), h: Math.max(1, px(sm['height'], 40)),
          text: type === 'rect' ? undefined : text,
          fontSize: px(sm['font-size'], 16), color: sm['color'] || '#181818',
          fill: fill || (type === 'button' ? '#007ecf' : '#e6effa'),
          weight: px(sm['font-weight'], 400), radius: px(sm['border-radius'], type === 'button' ? 8 : 0)
        })
      }
      for (const im of b.inner.matchAll(/<img[^>]*class="el"[^>]*src="([^"]*)"[^>]*style="([^"]*)"[^>]*>/gi)) {
        const sm = cssMap(im[2])
        elements.push({
          id: studioId('e'), type: 'image', x: px(sm['left'], 0), y: px(sm['top'], 0), w: Math.max(1, px(sm['width'], 100)), h: Math.max(1, px(sm['height'], 40)),
          image: im[1], radius: px(sm['border-radius'], 0), fontSize: 16, color: '#181818', fill: '#e6effa', weight: 400
        })
      }
      if (elements.length) { artboards.push({ id: studioId('b'), name, width, height, background, elements }); continue }
      let y = 30
      const addText = (text: string, fontSize: number, color: string, weight: number, h: number): void => {
        if (!text) return
        elements.push({ id: studioId('e'), type: 'text', x: 32, y, w: Math.max(80, width - 64), h, text, fontSize, color, weight })
        y += h + 10
      }
      const chip = stripTags((b.inner.match(/class="[^"]*\bchip\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div)>/i) || [])[1] || '')
      if (chip) {
        elements.push({ id: studioId('e'), type: 'button', x: 32, y, w: 72, h: 26, text: chip, fill: '#f1f3f5', color: '#666666', fontSize: 13, radius: 13, weight: 500 })
        y += 38
      }
      const h1 = stripTags((b.inner.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '')
      addText(h1, width < 400 ? 26 : 30, '#181818', 700, 42)
      const p = stripTags((b.inner.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '')
      addText(p, 15, '#555555', 400, 44)
      if (/class="[^"]*\bph\b/i.test(b.inner)) {
        elements.push({ id: studioId('e'), type: 'rect', x: 32, y, w: Math.max(80, width - 64), h: Math.max(80, Math.min(160, height - y - 90)), fill: '#e6effa', radius: 10 })
        y += Math.max(80, Math.min(160, height - y - 90)) + 12
      }
      const btn = stripTags((b.inner.match(/class="[^"]*\bbtn\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|button)>/i) || [])[1] || '')
      if (btn) elements.push({ id: studioId('e'), type: 'button', x: 32, y, w: 140, h: 40, text: btn, fill: '#007ecf', color: '#ffffff', fontSize: 15, radius: 8, weight: 600 })
      artboards.push({ id: studioId('b'), name, width, height, background, elements })
    }
    return { version: 1, artboards }
  } catch { return null }
}
