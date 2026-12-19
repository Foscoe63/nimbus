import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import {
  AlignCenter, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignLeft, AlignRight,
  AlignStartHorizontal, AlignStartVertical, ArrowDown, ArrowRight, ArrowUp, Check, ChevronsDown, ChevronsUp, Copy, Eye, EyeOff,
  Image as ImageIcon, Lock, MessageSquare, Minus, Plus, Redo2, Trash2, Undo2, Unlock
} from 'lucide-react'
import { Button, IconButton, Select, TextField } from '../common'
import { api } from '../../lib/api'
import { useDocHistory, useStudioKeys } from './StudioHistory'
import {
  SLIDE_LAYOUTS, SLIDES_FONTS, SLIDES_PRESETS, alignElementToBoard, duplicateDesignElement, duplicateSlide, elRadius,
  findSlidesPreset, layerLabel, lineShape, moveLayer, slideLayoutLabel, studioId,
  type ArtifactComment, type BoxAlign, type CommentAnchor, type DesignAlign, type DesignBoard, type DesignDoc, type DesignEl,
  type DesignElType, type DesignPrototypeLink, type LayerMove, type SlideItem, type SlidesDoc, type SlidesFontKey
} from '../../../shared/artifactStudio'

const LAYOUT_OPTIONS = SLIDE_LAYOUTS.map((l) => ({ value: l.value, label: l.label, description: l.hint }))
const FONT_OPTIONS = (Object.keys(SLIDES_FONTS) as SlidesFontKey[]).map((k) => ({ value: k, label: SLIDES_FONTS[k].label }))

/* ------------------------------ Slides editor ------------------------------ */

export function SlidesEditor({ doc, onChange, active, onActive }: {
  doc: SlidesDoc
  onChange(next: SlidesDoc): void
  active: number
  onActive(i: number): void
}) {
  const i = Math.min(Math.max(active, 0), doc.slides.length - 1)
  const slide = doc.slides[i]
  const history = useDocHistory(doc, onChange)
  const patch = (p: Partial<SlideItem>, key?: string): void => {
    history.commit({ ...doc, slides: doc.slides.map((s, idx) => (idx === i ? { ...s, ...p } : s)) }, key)
  }
  const setColor = (k: 'bg' | 'fg' | 'accent' | 'muted', v: string): void => {
    history.commit({ ...doc, theme: { ...doc.theme, [k]: v } }, 'theme:' + k)
  }
  const setFont = (k: 'fontHead' | 'fontBody', v: SlidesFontKey): void => {
    history.commit({ ...doc, theme: { ...doc.theme, [k]: v } })
  }
  const applyPreset = (id: string): void => {
    const p = SLIDES_PRESETS.find((x) => x.id === id)
    if (p) history.commit({ ...doc, theme: { ...p.theme } })
  }
  const setSlides = (slides: SlideItem[], next = i): void => {
    history.commit({ ...doc, slides })
    onActive(Math.max(0, Math.min(next, slides.length - 1)))
  }
  const sections = doc.sections || []
  const addSection = (): void => {
    const sec = { id: studioId('sec'), title: 'Section ' + (sections.length + 1), description: '', start: i }
    history.commit({
      ...doc,
      sections: [...sections, sec],
      slides: doc.slides.map((s, idx) => (idx === i ? { ...s, section: sec.id } : s))
    })
  }
  const updateSection = (id: string, p: Partial<{ title: string; description: string; start: number }>, key?: string): void => {
    history.commit({ ...doc, sections: sections.map((s) => (s.id === id ? { ...s, ...p } : s)) }, key)
  }
  const removeSection = (id: string): void => {
    history.commit({
      ...doc,
      sections: sections.filter((s) => s.id !== id),
      slides: doc.slides.map((s) => (s.section === id ? { ...s, section: undefined } : s))
    })
  }
  const addSlide = (): void => {
    const s: SlideItem = { id: studioId('s'), layout: 'title', kicker: '', title: 'New slide', body: '', bullets: [], notes: '' }
    setSlides([...doc.slides.slice(0, i + 1), s, ...doc.slides.slice(i + 1)], i + 1)
  }
  const dup = (): void => {
    if (!slide) return
    setSlides([...doc.slides.slice(0, i + 1), duplicateSlide(slide), ...doc.slides.slice(i + 1)], i + 1)
  }
  const del = (): void => {
    if (doc.slides.length <= 1) return
    const next = doc.slides.filter((_, idx) => idx !== i)
    setSlides(next, Math.min(i, next.length - 1))
  }
  const move = (dir: -1 | 1): void => {
    const j = i + dir
    if (j < 0 || j >= doc.slides.length) return
    const next = doc.slides.slice()
    const t = next[i]; next[i] = next[j]; next[j] = t
    setSlides(next, j)
  }
  const pickImage = async (): Promise<void> => {
    try {
      const r = await api.pickFiles({ images: true })
      const img = (r || []).find((x) => x.kind === 'image')
      if (img) patch({ image: img.data })
    } catch { /* canceled */ }
  }

  useStudioKeys({ undo: history.undo, redo: history.redo, duplicate: dup, remove: del })

  if (!slide) {
    return (
      <div className="stu">
        <div className="stu-main"><div className="stu-form" style={{ flex: '1 1 auto', minHeight: 0 }}><div className="stu-hint">This deck has no slides yet. Switch to Preview or add a slide.</div></div></div>
      </div>
    )
  }

  const presetId = findSlidesPreset(doc.theme)
  const headStack = (SLIDES_FONTS[doc.theme.fontHead] || SLIDES_FONTS.sans).stack
  const bodyStack = (SLIDES_FONTS[doc.theme.fontBody] || SLIDES_FONTS.sans).stack
  const titleLabel = slide.layout === 'quote' ? 'Quote' : 'Title'
  const bodyLabel = slide.layout === 'image' ? 'Alternate text' : slide.layout === 'quote' ? 'Attribution' : slide.layout === 'two-column' ? 'Left column' : slide.layout === 'section' ? 'Subtitle' : 'Body'
  const bulletsLabel = slide.layout === 'two-column' ? 'Right column (one per line)' : 'Bullets (one per line)'
  const hasBullets = slide.layout === 'bullets' || slide.layout === 'two-column'
  const bodyRows = slide.layout === 'quote' || slide.layout === 'section' ? 2 : slide.layout === 'two-column' ? 4 : 3

  return (
    <div className="stu">
      <div className="stu-side">
        <div className="stu-side-head">
          <span className="stu-side-title">Slides ({doc.slides.length})</span>
          <Button size="sm" icon={<Plus size={13} />} onClick={addSlide}>Add</Button>
        </div>
        <div className="stu-thumbs" role="listbox" aria-label="Slides">
          {doc.slides.map((s, idx) => {
            const sec = s.section ? sections.find((x) => x.id === s.section) : null
            return (
              <button key={s.id} type="button" role="option" aria-selected={idx === i} className={'stu-thumb' + (idx === i ? ' is-on' : '')} onClick={() => onActive(idx)}>
                <span className="stu-thumb-n">{idx + 1}</span>
                <span className="stu-thumb-txt">
                  <span className="nb-truncate">{s.title || 'Untitled slide'}</span>
                  <span className="stu-thumb-sub">{slideLayoutLabel(s.layout)}{sec ? ' · ' + (sec.title || sec.description || 'Section') : ''}{s.notes.trim() ? ' · notes' : ''}</span>
                </span>
              </button>
            )
          })}
        </div>
        <div className="stu-panel">
          <div className="stu-sec-title">Sections ({sections.length})</div>
          {sections.map((sec) => (
            <div key={sec.id} className="stu-field" style={{ paddingBottom: 6, borderBottom: '1px solid var(--c-border)' }}>
              <div className="stu-inline">
                <Button size="sm" variant={slide.section === sec.id ? 'primary' : 'ghost'} onClick={() => patch({ section: sec.id })}>Slide uses</Button>
                <span className="stu-thumb-sub" style={{ flex: 1 }}>starts slide {Math.min(doc.slides.length, sec.start + 1)}</span>
                <IconButton label="Go to section start" icon={<ArrowDown size={13} />} onClick={() => onActive(Math.max(0, Math.min(sec.start, doc.slides.length - 1)))} />
                <IconButton label="Remove section" icon={<Trash2 size={13} />} onClick={() => removeSection(sec.id)} />
              </div>
              <TextField label="Section title" value={sec.title || ''} onValueChange={(v) => updateSection(sec.id, { title: v }, 'sec:' + sec.id + ':title')} />
              <TextField label="Section description" value={sec.description} onValueChange={(v) => updateSection(sec.id, { description: v }, 'sec:' + sec.id + ':desc')} />
              <TextField label="Start slide (1-based)" type="number" value={String(sec.start + 1)} onValueChange={(v) => {
                const n = Number(v)
                if (Number.isFinite(n)) updateSection(sec.id, { start: Math.max(0, Math.min(doc.slides.length - 1, Math.round(n) - 1)) }, 'sec:' + sec.id + ':start')
              }} />
            </div>
          ))}
          <Button size="sm" icon={<Plus size={13} />} disabled={sections.length >= 40} onClick={addSection}>New section at slide {i + 1}</Button>
        </div>
      </div>
      <div className="stu-main">
        <div className="stu-bar">
          <Select size="sm" width={136} value={slide.layout} aria-label="Slide layout" onChange={(v) => patch({ layout: v as SlideItem['layout'] })}
            options={LAYOUT_OPTIONS} />
          {sections.length > 0 && (
            <Select size="sm" width={150} value={slide.section || ''} aria-label="Slide section"
              onChange={(v) => patch({ section: v || undefined })}
              options={[{ value: '', label: 'No section' }, ...sections.map((s) => ({ value: s.id, label: s.title || s.description || s.id }))]} />
          )}
          <span className="nb-spacer" />
          <IconButton label="Undo" shortcut="⌘Z" icon={<Undo2 size={14} />} disabled={!history.canUndo} onClick={history.undo} />
          <IconButton label="Redo" shortcut="⇧⌘Z" icon={<Redo2 size={14} />} disabled={!history.canRedo} onClick={history.redo} />
          <IconButton label="Move slide up" icon={<ArrowUp size={14} />} disabled={i === 0} onClick={() => move(-1)} />
          <IconButton label="Move slide down" icon={<ArrowDown size={14} />} disabled={i >= doc.slides.length - 1} onClick={() => move(1)} />
          <IconButton label="Duplicate slide" shortcut="⌘D" icon={<Copy size={14} />} onClick={dup} />
          <IconButton label="Delete slide" icon={<Trash2 size={14} />} disabled={doc.slides.length <= 1} onClick={del} />
        </div>
        <div className="stu-form" style={{ flex: '1 1 auto', minHeight: 0 }}>
          <TextField label="Kicker" value={slide.kicker} onValueChange={(v) => patch({ kicker: v }, 'slide:' + slide.id + ':kicker')} placeholder="Small label above the title" />
          <TextField label={titleLabel} value={slide.title} onValueChange={(v) => patch({ title: v }, 'slide:' + slide.id + ':title')} />
          <label className="stu-field">
            <span>{bodyLabel}</span>
            <textarea className="stu-ta" rows={bodyRows} aria-label={bodyLabel} value={slide.body} onChange={(e) => patch({ body: e.target.value }, 'slide:' + slide.id + ':body')} />
          </label>
          {hasBullets && (
            <label className="stu-field">
              <span>{bulletsLabel}</span>
              <textarea className="stu-ta" rows={5} aria-label={bulletsLabel} value={slide.bullets.join('\n')} onChange={(e) => patch({ bullets: e.target.value.split('\n') }, 'slide:' + slide.id + ':bullets')} />
            </label>
          )}
          {slide.layout === 'image' && (
            <>
              <div className="stu-inline">
                <Button size="sm" icon={<ImageIcon size={13} />} onClick={() => void pickImage()}>Choose image…</Button>
                {slide.image && <Button size="sm" variant="ghost" onClick={() => patch({ image: undefined })}>Remove image</Button>}
              </div>
              <TextField label="Caption" value={slide.caption || ''} onValueChange={(v) => patch({ caption: v }, 'slide:' + slide.id + ':caption')} />
            </>
          )}
          <label className="stu-field">
            <span>Speaker notes</span>
            <textarea className="stu-ta" rows={2} aria-label="Speaker notes" placeholder="Only shown to you — press N while presenting to open notes" value={slide.notes} onChange={(e) => patch({ notes: e.target.value }, 'slide:' + slide.id + ':notes')} />
          </label>
          <div className="stu-sec-title">Theme</div>
          <Select size="sm" aria-label="Theme preset" value={presetId} onChange={applyPreset}
            options={[...SLIDES_PRESETS.map((p) => ({ value: p.id, label: p.label })), ...(presetId === 'custom' ? [{ value: 'custom', label: 'Custom' }] : [])]} />
          <div className="stu-grid2">
            <div className="stu-field">
              <span>Heading font</span>
              <Select size="sm" aria-label="Heading font" value={doc.theme.fontHead} onChange={(v) => setFont('fontHead', v as SlidesFontKey)} options={FONT_OPTIONS} />
            </div>
            <div className="stu-field">
              <span>Body font</span>
              <Select size="sm" aria-label="Body font" value={doc.theme.fontBody} onChange={(v) => setFont('fontBody', v as SlidesFontKey)} options={FONT_OPTIONS} />
            </div>
          </div>
          <div className="stu-colors">
            <label className="stu-color"><span>Background</span><input type="color" value={doc.theme.bg} onChange={(e) => setColor('bg', e.target.value)} /></label>
            <label className="stu-color"><span>Text</span><input type="color" value={doc.theme.fg} onChange={(e) => setColor('fg', e.target.value)} /></label>
            <label className="stu-color"><span>Accent</span><input type="color" value={doc.theme.accent} onChange={(e) => setColor('accent', e.target.value)} /></label>
          </div>
          <div className="stu-live" style={{ background: doc.theme.bg, color: doc.theme.fg, fontFamily: bodyStack }}>
            {slide.kicker && <div className="stu-live-kicker" style={{ color: doc.theme.accent }}>{slide.kicker}</div>}
            {slide.layout === 'title' && (
              <>
                <div className="stu-live-title" style={{ fontFamily: headStack }}>{slide.title || 'Your title here'}</div>
                <div className="stu-live-body" style={{ whiteSpace: 'pre-line' }}>{slide.body}</div>
              </>
            )}
            {slide.layout === 'bullets' && (
              <>
                <div className="stu-live-h2" style={{ fontFamily: headStack }}>{slide.title || 'Key points'}</div>
                {slide.body && <div className="stu-live-body" style={{ whiteSpace: 'pre-line' }}>{slide.body}</div>}
                <ul>{slide.bullets.filter(Boolean).map((b, ix) => <li key={ix}>{b}</li>)}</ul>
              </>
            )}
            {slide.layout === 'two-column' && (
              <>
                <div className="stu-live-h2" style={{ fontFamily: headStack }}>{slide.title || 'Two columns'}</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="stu-live-body" style={{ whiteSpace: 'pre-line' }}>{slide.body}</div>
                  <ul style={{ marginTop: 0 }}>{slide.bullets.filter(Boolean).map((b, ix) => <li key={ix}>{b}</li>)}</ul>
                </div>
              </>
            )}
            {slide.layout === 'image' && (
              <>
                <div className="stu-live-h2" style={{ fontFamily: headStack }}>{slide.title || 'Image'}</div>
                <div className="stu-live-fig" style={slide.image ? { backgroundImage: 'url(' + slide.image + ')' } : undefined}>{!slide.image && 'Image'}</div>
                {slide.caption && <div className="stu-live-cap">{slide.caption}</div>}
              </>
            )}
            {slide.layout === 'quote' && (
              <>
                <div aria-hidden="true" style={{ fontFamily: headStack, fontSize: 34, lineHeight: 0.6, height: 16, color: doc.theme.accent }}>“</div>
                <blockquote className="stu-live-title" style={{ fontFamily: headStack, margin: 0, fontSize: 19, lineHeight: 1.2, whiteSpace: 'pre-line' }}>{slide.title || 'A quote worth keeping'}</blockquote>
                {slide.body && <div className="stu-live-cap" style={{ fontSize: 12, whiteSpace: 'pre-line' }}>— {slide.body}</div>}
              </>
            )}
            {slide.layout === 'section' && (
              <>
                <div style={{ fontSize: 10, letterSpacing: '.2em', color: doc.theme.muted }}>{String(i + 1).padStart(2, '0')}</div>
                <div className="stu-live-title" style={{ fontFamily: headStack }}>{slide.title || 'Section title'}</div>
                {slide.body && <div className="stu-live-body" style={{ whiteSpace: 'pre-line' }}>{slide.body}</div>}
              </>
            )}
            {slide.layout === 'blank' && (
              <>
                <div className="stu-live-title" style={{ fontFamily: headStack }}>{slide.title || ''}</div>
                <div className="stu-live-body" style={{ whiteSpace: 'pre-line' }}>{slide.body}</div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------ Design editor ------------------------------ */

function elStyle(el: DesignEl, scale: number): CSSProperties {
  const s: CSSProperties = { position: 'absolute', left: el.x * scale, top: el.y * scale, width: el.w * scale, height: el.h * scale, boxSizing: 'border-box' }
  const opacity = el.opacity ?? 1
  if (opacity < 1) s.opacity = opacity
  if (el.rotation) { s.transform = 'rotate(' + el.rotation + 'deg)'; s.transformOrigin = 'center center' }
  const r = elRadius(el)
  const align: DesignAlign = el.align === 'center' || el.align === 'right' ? el.align : 'left'
  const sw = el.strokeWidth || 0
  const hasStroke = !!el.stroke && sw > 0 && el.type !== 'line' && el.type !== 'arrow'
  if (hasStroke) s.border = sw * scale + 'px solid ' + el.stroke
  if (el.type === 'rect') { s.background = el.fill || '#e6effa'; s.borderRadius = r * scale }
  else if (el.type === 'ellipse') { s.background = el.fill || '#e6effa'; s.borderRadius = '9999px' }
  else if (el.type === 'button') {
    s.display = 'flex'; s.alignItems = 'center'; s.justifyContent = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start'; s.textAlign = align
    s.background = el.fill || '#007ecf'; s.color = el.color || '#ffffff'; s.borderRadius = r * scale
    s.fontSize = (el.fontSize || 15) * scale; s.fontWeight = el.weight || 600; s.padding = '0 ' + 8 * scale + 'px'; s.overflow = 'hidden'
  } else if (el.type === 'text') {
    s.color = el.color || '#181818'; s.fontSize = (el.fontSize || 16) * scale; s.fontWeight = el.weight || 400
    s.textAlign = align; s.lineHeight = 1.25; s.whiteSpace = 'pre-wrap'; s.overflow = 'hidden'
    if (r > 0) s.borderRadius = r * scale
  } else if (el.type === 'image') {
    s.objectFit = 'cover'; s.borderRadius = r * scale; s.overflow = 'hidden'
  } else if (el.type === 'line' || el.type === 'arrow') {
    s.overflow = 'visible'
  }
  return s
}

function LineGraphic({ el }: { el: DesignEl }) {
  const sh = lineShape(el)
  const w = Math.max(1, el.w)
  const h = Math.max(1, el.h)
  return (
    <svg width="100%" height="100%" viewBox={'0 0 ' + w + ' ' + h} preserveAspectRatio="none" aria-hidden="true" style={{ display: 'block', overflow: 'visible', pointerEvents: 'none' }}>
      <line x1={sh.x1} y1={sh.y1} x2={sh.x2} y2={sh.y2} stroke={sh.stroke} strokeWidth={sh.strokeWidth} strokeLinecap="round" />
      {sh.head && <polygon points={sh.head} fill={sh.stroke} />}
    </svg>
  )
}

const TYPE_OPTIONS: { value: DesignElType; label: string }[] = [
  { value: 'text', label: 'Text' }, { value: 'button', label: 'Button' }, { value: 'rect', label: 'Rectangle' },
  { value: 'ellipse', label: 'Ellipse' }, { value: 'image', label: 'Image' }, { value: 'line', label: 'Line' }, { value: 'arrow', label: 'Arrow' }
]

function clampNum(v: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, v)) }

export function DesignEditor({ doc, onChange, activeBoard, onActiveBoard, selectedEl, onSelectEl }: {
  doc: DesignDoc
  onChange(next: DesignDoc): void
  activeBoard: number
  onActiveBoard(i: number): void
  selectedEl: string | null
  onSelectEl(id: string | null): void
}) {
  const bi = Math.min(Math.max(activeBoard, 0), doc.artboards.length - 1)
  const board = doc.artboards[bi]
  const pages = doc.pages && doc.pages.length ? doc.pages : [{ id: 'page-1', name: 'Page 1' }]
  const activePage = board.page || pages[0].id
  const scale = Math.min(1, 720 / Math.max(120, board.width))
  const stateRef = useRef({ doc, bi, scale })
  stateRef.current = { doc, bi, scale }
  const history = useDocHistory(doc, onChange)
  const historyRef = useRef(history)
  historyRef.current = history
  const [editingId, setEditingId] = useState<string | null>(null)
  const el = selectedEl ? board.elements.find((e) => e.id === selectedEl) || null : null
  const elIdx = el ? board.elements.findIndex((e) => e.id === el.id) : -1

  const patchBoard = (p: Partial<DesignBoard>, key?: string): void => {
    history.commit({ ...doc, artboards: doc.artboards.map((b, idx) => (idx === bi ? { ...b, ...p } : b)) }, key)
  }
  const patchEl = (id: string, p: Partial<DesignEl>, key?: string): void => {
    const st = stateRef.current
    const d: DesignDoc = { ...st.doc, artboards: st.doc.artboards.map((b, idx) => (idx === st.bi ? { ...b, elements: b.elements.map((e) => (e.id === id ? { ...e, ...p } : e)) } : b)) }
    historyRef.current.commit(d, key)
  }
  const addEl = (type: DesignElType): void => {
    const n = board.elements.length
    const base = { id: studioId('e'), type, x: 40 + (n % 5) * 16, y: 40 + (n % 7) * 16, rotation: 0, opacity: 1, strokeWidth: 0, locked: false, hidden: false }
    let e: DesignEl
    if (type === 'text') e = { ...base, w: 220, h: 34, text: 'New text', fontSize: 20, color: '#181818', weight: 600, borderRadius: 0, align: 'left' }
    else if (type === 'button') e = { ...base, w: 140, h: 40, text: 'Button', fill: '#007ecf', color: '#ffffff', fontSize: 15, borderRadius: 8, weight: 600, align: 'center' }
    else if (type === 'ellipse') e = { ...base, w: 110, h: 110, fill: '#e6effa', color: '#181818', borderRadius: 9999, fontSize: 16, weight: 400, align: 'left' }
    else if (type === 'image') e = { ...base, w: 200, h: 130, image: undefined, borderRadius: 8, align: 'left' }
    else if (type === 'line') e = { ...base, w: 160, h: 12, stroke: '#181818', strokeWidth: 3, color: '#181818', borderRadius: 0, align: 'left' }
    else if (type === 'arrow') e = { ...base, w: 160, h: 24, stroke: '#181818', strokeWidth: 3, color: '#181818', borderRadius: 0, align: 'left' }
    else e = { ...base, w: 160, h: 100, fill: '#e6effa', borderRadius: 8, align: 'left' }
    patchBoard({ elements: [...board.elements, e] })
    onSelectEl(e.id)
  }
  const pickImageFor = async (id: string | null, w: number, h: number): Promise<void> => {
    try {
      const r = await api.pickFiles({ images: true })
      const img = (r || []).find((x) => x.kind === 'image')
      if (!img) return
      if (id) patchEl(id, { image: img.data })
      else {
        const e: DesignEl = { id: studioId('e'), type: 'image', x: 40, y: 40, w, h, image: img.data, borderRadius: 8, rotation: 0, opacity: 1, locked: false, hidden: false, align: 'left' }
        patchBoard({ elements: [...board.elements, e] })
        onSelectEl(e.id)
      }
    } catch { /* canceled */ }
  }
  const deleteEl = (id: string): void => {
    setEditingId(null)
    patchBoard({ elements: board.elements.filter((e) => e.id !== id) })
    onSelectEl(null)
  }
  const duplicateEl = (target?: DesignEl | null): void => {
    const src = target ?? el
    if (!src) return
    const copy = duplicateDesignElement(src)
    const arr = board.elements.slice()
    const idx = arr.findIndex((e) => e.id === src.id)
    arr.splice(idx + 1, 0, copy)
    patchBoard({ elements: arr })
    onSelectEl(copy.id)
  }
  const moveEl = (move: LayerMove, target?: DesignEl | null): void => {
    const src = target ?? el
    if (!src) return
    patchBoard({ elements: moveLayer(board.elements, src.id, move) })
  }
  const alignEl = (a: BoxAlign): void => {
    if (!el) return
    patchEl(el.id, alignElementToBoard(el, board.width, board.height, a))
  }
  const toggleLock = (target: DesignEl): void => { patchEl(target.id, { locked: !target.locked }) }
  const toggleHidden = (target: DesignEl): void => {
    if (!target.hidden && editingId === target.id) setEditingId(null)
    patchEl(target.id, { hidden: !target.hidden })
  }
  const addBoard = (): void => {
    const b: DesignBoard = { id: studioId('b'), name: 'Artboard ' + (doc.artboards.length + 1), width: 560, height: 360, background: '#ffffff', elements: [], page: activePage }
    history.commit({ ...doc, artboards: [...doc.artboards, b] })
    onActiveBoard(doc.artboards.length)
    onSelectEl(null)
    setEditingId(null)
  }
  const deleteBoard = (): void => {
    if (doc.artboards.length <= 1) return
    const next = doc.artboards.filter((_, idx) => idx !== bi)
    history.commit({ ...doc, artboards: next })
    onActiveBoard(Math.max(0, Math.min(bi, next.length - 1)))
    onSelectEl(null)
    setEditingId(null)
  }
  const addPage = (): void => {
    const id = studioId('p')
    history.commit({ ...doc, pages: [...pages, { id, name: 'Page ' + (pages.length + 1) }] })
  }
  const renamePage = (id: string, name: string, key?: string): void => {
    history.commit({ ...doc, pages: pages.map((p) => (p.id === id ? { ...p, name } : p)) }, key)
  }
  const deletePage = (id: string): void => {
    if (pages.length <= 1) return
    const rest = pages.filter((p) => p.id !== id)
    const fallbackPage = rest[0].id
    const nextBoards = doc.artboards.map((b) => (b.page === id ? { ...b, page: fallbackPage } : b))
    history.commit({ ...doc, pages: rest, artboards: nextBoards })
  }
  const selectPage = (pid: string): void => {
    const idx = doc.artboards.findIndex((b) => (b.page || pages[0].id) === pid)
    if (idx >= 0) {
      onActiveBoard(idx)
      onSelectEl(null)
      setEditingId(null)
      return
    }
    const pageName = pages.find((p) => p.id === pid)?.name || 'Artboard'
    const b: DesignBoard = { id: studioId('b'), name: pageName + ' — 1', width: 560, height: 360, background: '#ffffff', elements: [], page: pid }
    history.commit({ ...doc, artboards: [...doc.artboards, b] })
    onActiveBoard(doc.artboards.length)
    onSelectEl(null)
    setEditingId(null)
  }
  const links = board.links || []
  const patchLinks = (next: DesignPrototypeLink[], key?: string): void => {
    patchBoard({ links: next.length ? next : undefined }, key)
  }
  const addLink = (): void => {
    const source = el?.id || board.elements[0]?.id || ''
    const targetBoard = doc.artboards.find((b) => b.id !== board.id)?.id || board.id
    if (!source) return
    patchLinks([...links, { id: studioId('l'), source, targetBoard, action: 'navigate' }])
  }
  const updateLink = (id: string, p: Partial<DesignPrototypeLink>, key?: string): void => {
    patchLinks(links.map((l) => (l.id === id ? { ...l, ...p } : l)), key)
  }
  const removeLink = (id: string): void => {
    patchLinks(links.filter((l) => l.id !== id))
  }

  useStudioKeys({
    undo: history.undo,
    redo: history.redo,
    duplicate: () => { if (el) duplicateEl(el) },
    remove: () => { if (el && !el.locked) deleteEl(el.id) },
    escape: () => { if (!editingId) onSelectEl(null) }
  })
  useEffect(() => {
    if (editingId && !board.elements.some((e) => e.id === editingId && !e.hidden)) setEditingId(null)
  }, [editingId, board.elements])

  const startDrag = (e: ReactPointerEvent, target: DesignEl, mode: 'move' | 'resize'): void => {
    e.stopPropagation()
    onSelectEl(target.id)
    if (target.locked) return
    e.preventDefault()
    const gesture = studioId('g')
    const key = 'gesture:' + gesture
    const startX = e.clientX
    const startY = e.clientY
    const ox = target.x, oy = target.y, ow = target.w, oh = target.h
    const minH = target.type === 'line' || target.type === 'arrow' ? 8 : 16
    const onMove = (ev: globalThis.PointerEvent): void => {
      const s = stateRef.current.scale
      const dx = (ev.clientX - startX) / s
      const dy = (ev.clientY - startY) / s
      if (mode === 'move') patchEl(target.id, { x: Math.round(ox + dx), y: Math.round(oy + dy) }, key)
      else patchEl(target.id, { w: Math.max(20, Math.round(ow + dx)), h: Math.max(minH, Math.round(oh + dy)) }, key)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  const num = (v: string, fallback: number): number => { if (v.trim() === '') return fallback; const n = Number(v); return Number.isFinite(n) ? n : fallback }
  const isLine = el?.type === 'line' || el?.type === 'arrow'
  const layers = board.elements.map((e, idx) => ({ e, idx })).reverse()

  return (
    <div className="stu stu-design">
      <div className="stu-side">
        <div className="stu-side-head">
          <span className="stu-side-title">Artboards ({doc.artboards.length})</span>
          <Button size="sm" icon={<Plus size={13} />} onClick={addBoard}>Add</Button>
        </div>
        <div className="stu-thumbs" role="listbox" aria-label="Artboards">
          {doc.artboards.map((b, idx) => (
            <button key={b.id} type="button" role="option" aria-selected={idx === bi} className={'stu-thumb' + (idx === bi ? ' is-on' : '')} onClick={() => { onActiveBoard(idx); onSelectEl(null); setEditingId(null) }}>
              <span className="stu-thumb-n">{idx + 1}</span>
              <span className="stu-thumb-txt"><span className="nb-truncate">{b.name}</span><span className="stu-thumb-sub">{b.width} × {b.height}{(b.links || []).length ? ' · ' + (b.links || []).length + ' link' + ((b.links || []).length === 1 ? '' : 's') : ''}</span></span>
            </button>
          ))}
        </div>
        <div className="stu-panel">
          <div className="stu-sec-title">Pages ({pages.length})</div>
          <div className="stu-inline" style={{ flexWrap: 'wrap' }}>
            {pages.map((p) => (
              <Button key={p.id} size="sm" variant={p.id === activePage ? 'primary' : 'ghost'} onClick={() => selectPage(p.id)}>{p.name}</Button>
            ))}
            <Button size="sm" icon={<Plus size={13} />} onClick={addPage}>Add page</Button>
          </div>
          <TextField label="Page name" value={(pages.find((p) => p.id === activePage) || pages[0]).name} onValueChange={(v) => renamePage(activePage, v, 'page:name:' + activePage)} />
          {pages.length > 1 && <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => deletePage(activePage)}>Delete page</Button>}
        </div>
        <div className="stu-panel">
          <div className="stu-sec-title">Artboard</div>
          <TextField label="Name" value={board.name} onValueChange={(v) => patchBoard({ name: v }, 'board:name')} />
          <Select size="sm" aria-label="Board page" value={activePage} onChange={(v) => patchBoard({ page: v }, 'board:page')}
            options={pages.map((p) => ({ value: p.id, label: p.name }))} />
          <div className="stu-grid2">
            <TextField label="Width" type="number" value={String(board.width)} onValueChange={(v) => patchBoard({ width: Math.max(120, num(v, board.width)) }, 'board:width')} />
            <TextField label="Height" type="number" value={String(board.height)} onValueChange={(v) => patchBoard({ height: Math.max(120, num(v, board.height)) }, 'board:height')} />
          </div>
          <label className="stu-color"><span>Background</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(board.background) ? board.background : '#ffffff'} onChange={(e) => patchBoard({ background: e.target.value }, 'board:bg')} /></label>
          <label className="stu-field">
            <span>Board notes</span>
            <textarea className="stu-ta" rows={2} aria-label="Board notes" value={board.notes || ''} onChange={(e) => patchBoard({ notes: e.target.value }, 'board:notes:' + board.id)} />
          </label>
          <label className="stu-inline" style={{ gap: 6 }}>
            <input type="checkbox" checked={!!board.is_interactive} onChange={(e) => patchBoard({ is_interactive: e.target.checked })} />
            <span>Interactive prototype board</span>
          </label>
          <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} disabled={doc.artboards.length <= 1} onClick={deleteBoard}>Delete artboard</Button>
        </div>
        <div className="stu-panel" style={{ flex: '1 1 auto', minHeight: 0 }}>
          <div className="stu-sec-title">Layers ({board.elements.length})</div>
          <div className="stu-thumbs" role="listbox" aria-label="Layers" style={{ maxHeight: 'none', overflowY: 'visible', padding: 0 }}>
            {layers.map(({ e, idx }) => (
              <div key={e.id} role="option" aria-selected={selectedEl === e.id} tabIndex={0}
                className={'stu-thumb' + (selectedEl === e.id ? ' is-on' : '')}
                style={{ padding: '4px 6px', opacity: e.hidden ? 0.55 : 1 }}
                onClick={() => onSelectEl(e.id)}
                onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onSelectEl(e.id) } }}>
                <span className="stu-thumb-n" style={{ width: 18, height: 18, fontSize: 10 }} aria-hidden="true">{idx + 1}</span>
                <span className="stu-thumb-txt" style={{ flex: 1 }}>
                  <span className="nb-truncate">{layerLabel(e)}</span>
                </span>
                <IconButton label={e.hidden ? 'Show ' + layerLabel(e) : 'Hide ' + layerLabel(e)} icon={e.hidden ? <EyeOff size={13} /> : <Eye size={13} />} onClick={(ev) => { ev.stopPropagation(); toggleHidden(e) }} />
                <IconButton label={e.locked ? 'Unlock ' + layerLabel(e) : 'Lock ' + layerLabel(e)} icon={e.locked ? <Lock size={13} /> : <Unlock size={13} />} onClick={(ev) => { ev.stopPropagation(); toggleLock(e) }} />
              </div>
            ))}
            {board.elements.length === 0 && <div className="stu-hint">No layers yet. Add text, shapes or lines from the toolbar; the top layer paints last.</div>}
          </div>
        </div>
      </div>
      <div className="stu-main">
        <div className="stu-bar">
          <Button size="sm" onClick={() => addEl('text')}>+ Text</Button>
          <Button size="sm" onClick={() => addEl('button')}>+ Button</Button>
          <Button size="sm" onClick={() => addEl('rect')}>+ Rect</Button>
          <Button size="sm" onClick={() => addEl('ellipse')}>+ Ellipse</Button>
          <Button size="sm" icon={<Minus size={13} />} onClick={() => addEl('line')}>+ Line</Button>
          <Button size="sm" icon={<ArrowRight size={13} />} onClick={() => addEl('arrow')}>+ Arrow</Button>
          <Button size="sm" icon={<ImageIcon size={13} />} onClick={() => void pickImageFor(null, 200, 130)}>+ Image</Button>
          <span className="nb-spacer" />
          <IconButton label="Undo" shortcut="⌘Z" icon={<Undo2 size={14} />} disabled={!history.canUndo} onClick={history.undo} />
          <IconButton label="Redo" shortcut="⇧⌘Z" icon={<Redo2 size={14} />} disabled={!history.canRedo} onClick={history.redo} />
          <span className="stu-zoom">{Math.round(scale * 100)}%</span>
        </div>
        <div className="stu-canvas-wrap" onPointerDown={(e) => { if (e.target === e.currentTarget) { onSelectEl(null); setEditingId(null) } }}>
          <div className="stu-board" style={{ width: board.width * scale, height: board.height * scale, background: board.background }}
            onPointerDown={(e) => { if (e.target === e.currentTarget) { onSelectEl(null); setEditingId(null) } }}>
            {board.elements.filter((e) => !e.hidden).map((e) => {
              const editing = editingId === e.id
              const editable = (e.type === 'text' || e.type === 'button') && !e.locked
              return (
                <div key={e.id} className={'stu-el' + (selectedEl === e.id ? ' is-sel' : '')}
                  style={{ ...elStyle(e, scale), cursor: e.locked ? 'default' : undefined }}
                  onClick={(ev) => { ev.stopPropagation(); onSelectEl(e.id) }}
                  onDoubleClick={(ev) => { if (editable) { ev.stopPropagation(); onSelectEl(e.id); setEditingId(e.id) } }}
                  onPointerDown={(ev) => { if (!editing) startDrag(ev, e, 'move') }}>
                  {editing ? (
                    <textarea
                      className="stu-ta"
                      aria-label={e.type === 'button' ? 'Edit button label' : 'Edit text'}
                      autoFocus
                      value={e.text || ''}
                      onFocus={(ev) => ev.currentTarget.select()}
                      onChange={(ev) => patchEl(e.id, { text: ev.target.value }, 'edit:' + e.id)}
                      onPointerDown={(ev) => ev.stopPropagation()}
                      onDoubleClick={(ev) => ev.stopPropagation()}
                      onBlur={() => setEditingId(null)}
                      onKeyDown={(ev) => {
                        ev.stopPropagation()
                        if (ev.key === 'Escape' || (ev.key === 'Enter' && (e.type === 'button' || (!ev.shiftKey && ev.metaKey)))) {
                          ev.preventDefault()
                          ev.currentTarget.blur()
                        }
                      }}
                      style={{
                        position: 'absolute', inset: 0, width: '100%', height: '100%', resize: 'none', boxSizing: 'border-box',
                        margin: 0, padding: 0, border: '1px solid var(--c-accent)', borderRadius: elRadius(e) * scale,
                        background: 'transparent', outline: 'none', overflow: 'hidden',
                        color: e.color || (e.type === 'button' ? '#ffffff' : '#181818'),
                        fontFamily: 'inherit', fontSize: (e.fontSize || (e.type === 'button' ? 15 : 16)) * scale,
                        fontWeight: e.weight || (e.type === 'button' ? 600 : 400), lineHeight: 1.25,
                        textAlign: e.align || (e.type === 'button' ? 'center' : 'left')
                      }}
                    />
                  ) : e.type === 'line' || e.type === 'arrow' ? (
                    <LineGraphic el={e} />
                  ) : e.type === 'image' ? (
                    e.image ? <img src={e.image} alt="" draggable={false} style={{ width: '100%', height: '100%', display: 'block', objectFit: 'cover', borderRadius: elRadius(e) * scale, pointerEvents: 'none' }} /> : <span style={{ fontSize: 12, color: '#888' }}>Image</span>
                  ) : e.type === 'text' || e.type === 'button' ? (e.text || (e.type === 'button' ? 'Button' : 'Text')) : null}
                  {selectedEl === e.id && !e.locked && !editing && <span className="stu-handle" onPointerDown={(ev) => startDrag(ev, e, 'resize')} />}
                </div>
              )
            })}
            {(board.links || []).map((l) => {
              const src = board.elements.find((e) => e.id === l.source)
              if (!src) return null
              const targetName = doc.artboards.find((b) => b.id === l.targetBoard)?.name || l.targetBoard
              const label = l.label || (l.action === 'url' ? (l.url || 'Link') : 'Go to ' + targetName)
              return (
                <div key={l.id} aria-hidden="true" title={'Prototype link: ' + label}
                  style={{ position: 'absolute', left: src.x * scale, top: src.y * scale, width: Math.max(8, src.w * scale), height: Math.max(8, src.h * scale), border: '2px dashed var(--c-accent)', borderRadius: 6, background: 'color-mix(in srgb, var(--c-accent) 12%, transparent)', pointerEvents: 'none', zIndex: 5 }} />
              )
            })}
          </div>
        </div>
      </div>
      <div className="stu-side stu-props">
        <div className="stu-panel" style={{ flex: '1 1 auto', minHeight: 0 }}>
          <div className="stu-sec-title">{el ? 'Element' : 'Nothing selected'}</div>
          {el ? (
            <>
              {el.hidden && <div className="stu-hint">This layer is hidden. Use the eye button in Layers to show it again.</div>}
              {el.locked && <div className="stu-hint">This layer is locked. Unlock it to move or edit it on the canvas.</div>}
              <Select size="sm" value={el.type} aria-label="Element type" onChange={(v) => patchEl(el.id, { type: v as DesignElType })}
                options={TYPE_OPTIONS} />
              {(el.type === 'text' || el.type === 'button') && (
                <>
                  <label className="stu-field"><span>{el.type === 'button' ? 'Label' : 'Text'}</span><textarea className="stu-ta" rows={3} value={el.text || ''} onChange={(e) => patchEl(el.id, { text: e.target.value }, 'text:' + el.id)} /></label>
                  <div className="stu-field">
                    <span>Alignment</span>
                    <div className="stu-inline" role="group" aria-label="Text alignment">
                      <IconButton label="Align text left" icon={<AlignLeft size={14} />} active={(el.align || 'left') === 'left'} onClick={() => patchEl(el.id, { align: 'left' })} />
                      <IconButton label="Align text center" icon={<AlignCenter size={14} />} active={el.align === 'center'} onClick={() => patchEl(el.id, { align: 'center' })} />
                      <IconButton label="Align text right" icon={<AlignRight size={14} />} active={el.align === 'right'} onClick={() => patchEl(el.id, { align: 'right' })} />
                    </div>
                  </div>
                  <div className="stu-hint">Double-click on the canvas to edit this text in place.</div>
                </>
              )}
              {el.type === 'image' && (
                <div className="stu-inline">
                  <Button size="sm" icon={<ImageIcon size={13} />} onClick={() => void pickImageFor(el.id, el.w, el.h)}>Choose image…</Button>
                  {el.image && <Button size="sm" variant="ghost" onClick={() => patchEl(el.id, { image: undefined })}>Remove image</Button>}
                </div>
              )}
              <div className="stu-grid2">
                <TextField label="X" type="number" value={String(el.x)} onValueChange={(v) => patchEl(el.id, { x: Math.round(num(v, el.x)) }, 'x:' + el.id)} />
                <TextField label="Y" type="number" value={String(el.y)} onValueChange={(v) => patchEl(el.id, { y: Math.round(num(v, el.y)) }, 'y:' + el.id)} />
                <TextField label="Width" type="number" value={String(el.w)} onValueChange={(v) => patchEl(el.id, { w: Math.max(10, Math.round(num(v, el.w))) }, 'w:' + el.id)} />
                <TextField label="Height" type="number" value={String(el.h)} onValueChange={(v) => patchEl(el.id, { h: Math.max(8, Math.round(num(v, el.h))) }, 'h:' + el.id)} />
              </div>
              {(el.type === 'text' || el.type === 'button') && (
                <div className="stu-grid2">
                  <TextField label="Font size" type="number" value={String(el.fontSize || 16)} onValueChange={(v) => patchEl(el.id, { fontSize: Math.max(8, num(v, el.fontSize || 16)) }, 'fs:' + el.id)} />
                  <TextField label="Weight" type="number" value={String(el.weight || 400)} onValueChange={(v) => patchEl(el.id, { weight: clampNum(num(v, el.weight || 400), 100, 900) }, 'fw:' + el.id)} />
                </div>
              )}
              <div className="stu-grid2">
                <TextField label="Rotation °" type="number" value={String(Math.round(el.rotation || 0))} onValueChange={(v) => patchEl(el.id, { rotation: clampNum(num(v, el.rotation || 0), -360, 360) }, 'rot:' + el.id)} />
                <TextField label="Opacity %" type="number" value={String(Math.round((el.opacity ?? 1) * 100))} onValueChange={(v) => patchEl(el.id, { opacity: clampNum(num(v, Math.round((el.opacity ?? 1) * 100)), 0, 100) / 100 }, 'op:' + el.id)} />
              </div>
              <div className="stu-colors">
                {(el.type === 'text' || el.type === 'button') && <label className="stu-color"><span>Text color</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(el.color || '') ? el.color! : '#181818'} onChange={(e) => patchEl(el.id, { color: e.target.value }, 'color:' + el.id)} /></label>}
                {(el.type === 'rect' || el.type === 'ellipse' || el.type === 'button') && <label className="stu-color"><span>Fill</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(el.fill || '') ? el.fill! : '#007ecf'} onChange={(e) => patchEl(el.id, { fill: e.target.value }, 'fill:' + el.id)} /></label>}
                {el.type !== 'image' && (
                  <label className="stu-color"><span>{isLine ? 'Line color' : 'Stroke'}</span>
                    <input type="color" value={/^#[0-9a-f]{6}$/i.test(el.stroke || '') ? el.stroke! : (isLine ? '#181818' : '#e6effa')} onChange={(e) => patchEl(el.id, { stroke: e.target.value }, 'stroke:' + el.id)} />
                  </label>
                )}
              </div>
              <div className="stu-grid2">
                {el.type !== 'image' && (
                  <TextField label={isLine ? 'Line width' : 'Stroke width'} type="number" value={String(el.strokeWidth || (isLine ? 3 : 0))} onValueChange={(v) => patchEl(el.id, { strokeWidth: clampNum(num(v, isLine ? 3 : 0), 0, 40) }, 'sw:' + el.id)} />
                )}
                {(el.type === 'rect' || el.type === 'button' || el.type === 'image') && (
                  <TextField label="Corner radius" type="number" value={String(elRadius(el))} onValueChange={(v) => patchEl(el.id, { borderRadius: Math.max(0, num(v, elRadius(el))) }, 'radius:' + el.id)} />
                )}
              </div>
              <div className="stu-field">
                <span>Align to artboard</span>
                <div className="stu-inline" role="group" aria-label="Align to artboard">
                  <IconButton label="Align left" icon={<AlignStartVertical size={14} />} onClick={() => alignEl('left')} />
                  <IconButton label="Align horizontal center" icon={<AlignCenterVertical size={14} />} onClick={() => alignEl('center-h')} />
                  <IconButton label="Align right" icon={<AlignEndVertical size={14} />} onClick={() => alignEl('right')} />
                  <IconButton label="Align top" icon={<AlignStartHorizontal size={14} />} onClick={() => alignEl('top')} />
                  <IconButton label="Align vertical center" icon={<AlignCenterHorizontal size={14} />} onClick={() => alignEl('middle')} />
                  <IconButton label="Align bottom" icon={<AlignEndHorizontal size={14} />} onClick={() => alignEl('bottom')} />
                </div>
              </div>
              <div className="stu-field">
                <span>Layer order</span>
                <div className="stu-inline" role="group" aria-label="Layer order">
                  <IconButton label="Send to back" icon={<ChevronsDown size={14} />} disabled={elIdx <= 0} onClick={() => moveEl('bottom')} />
                  <IconButton label="Send backward" icon={<ArrowDown size={14} />} disabled={elIdx <= 0} onClick={() => moveEl('down')} />
                  <IconButton label="Bring forward" icon={<ArrowUp size={14} />} disabled={elIdx < 0 || elIdx >= board.elements.length - 1} onClick={() => moveEl('up')} />
                  <IconButton label="Bring to front" icon={<ChevronsUp size={14} />} disabled={elIdx < 0 || elIdx >= board.elements.length - 1} onClick={() => moveEl('top')} />
                </div>
              </div>
              <div className="stu-inline">
                <IconButton label={el.locked ? 'Unlock element' : 'Lock element'} icon={el.locked ? <Lock size={14} /> : <Unlock size={14} />} active={!!el.locked} onClick={() => toggleLock(el)} />
                <IconButton label={el.hidden ? 'Show element' : 'Hide element'} icon={el.hidden ? <EyeOff size={14} /> : <Eye size={14} />} active={!!el.hidden} onClick={() => toggleHidden(el)} />
                <span className="nb-spacer" />
                <Button size="sm" icon={<Copy size={13} />} onClick={() => duplicateEl(el)}>Duplicate</Button>
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} disabled={!!el.locked} onClick={() => deleteEl(el.id)}>Delete</Button>
              </div>
            </>
          ) : (
            <div className="stu-hint">Click an element on the canvas or in Layers to edit it. Drag to move; drag the corner handle to resize. Double-click text to edit in place.</div>
          )}
          <div className="stu-sec-title" style={{ marginTop: 8 }}>Prototype links ({links.length})</div>
          {links.map((l) => {
            const srcEl = board.elements.find((e) => e.id === l.source)
            return (
              <div key={l.id} className="stu-field" style={{ paddingBottom: 6, borderBottom: '1px solid var(--c-border)' }}>
                <div className="stu-inline">
                  <span className="stu-thumb-sub nb-truncate" style={{ flex: 1 }}>{srcEl ? layerLabel(srcEl) : 'Missing element'}</span>
                  <IconButton label="Remove prototype link" icon={<Trash2 size={13} />} onClick={() => removeLink(l.id)} />
                </div>
                <Select size="sm" aria-label="Link source element" value={l.source} onChange={(v) => updateLink(l.id, { source: v })}
                  options={board.elements.map((e) => ({ value: e.id, label: layerLabel(e) }))} />
                <Select size="sm" aria-label="Link action" value={l.action || 'navigate'}
                  onChange={(v) => updateLink(l.id, v === 'url' ? { action: 'url' } : { action: v as 'navigate' | 'back', url: undefined })}
                  options={[{ value: 'navigate', label: 'Go to board' }, { value: 'back', label: 'Back' }, { value: 'url', label: 'Open URL' }]} />
                {(l.action || 'navigate') === 'url' ? (
                  <TextField label="URL" value={l.url || ''} onValueChange={(v) => updateLink(l.id, { url: v }, 'link:url:' + l.id)} />
                ) : (
                  <Select size="sm" aria-label="Target board" value={l.targetBoard} onChange={(v) => updateLink(l.id, { targetBoard: v })}
                    options={doc.artboards.map((b) => ({ value: b.id, label: b.name }))} />
                )}
                <TextField label="Link label" value={l.label || ''} onValueChange={(v) => updateLink(l.id, { label: v }, 'link:label:' + l.id)} />
              </div>
            )
          })}
          <Button size="sm" icon={<Plus size={13} />} disabled={board.elements.length === 0} onClick={addLink}>Add prototype link{el ? ' from selected' : ''}</Button>
          <div className="stu-hint">Shortcuts: ⌘Z undo, ⇧⌘Z redo, ⌘D duplicate, Delete remove (when not typing).</div>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------ Comments panel ------------------------------ */

export function anchorLabel(anchor: CommentAnchor | undefined): string {
  if (!anchor) return 'General'
  if (anchor.text) return '“' + (anchor.text.length > 48 ? anchor.text.slice(0, 46) + '…' : anchor.text) + '”'
  if (anchor.slide !== undefined) return 'Slide ' + (anchor.slide + 1)
  if (anchor.elementId) return 'Element ' + anchor.elementId
  if (anchor.selector) return 'Selection'
  return 'General'
}

export function CommentsPanel({ comments, onChange, pendingAnchor, onClearAnchor, selectedId, onSelect, onAsk }: {
  comments: ArtifactComment[]
  onChange(next: ArtifactComment[]): void
  pendingAnchor: CommentAnchor | null
  onClearAnchor?(): void
  selectedId?: string | null
  onSelect?(c: ArtifactComment): void
  onAsk?(c: ArtifactComment): void
}) {
  const [text, setText] = useState('')
  const add = (): void => {
    const body = text.trim()
    if (!body) return
    const c: ArtifactComment = { id: studioId('c'), body, author: 'You', createdAt: Date.now(), anchor: pendingAnchor || undefined }
    onChange([...comments, c])
    setText('')
    onClearAnchor?.()
  }
  const toggle = (id: string): void => onChange(comments.map((c) => (c.id === id ? { ...c, resolved: !c.resolved } : c)))
  const remove = (id: string): void => onChange(comments.filter((c) => c.id !== id))
  const openCount = comments.filter((c) => !c.resolved).length
  return (
    <aside className="av-comments" aria-label="Artifact comments">
      <div className="av-comments-head">
        <MessageSquare size={15} />
        <span>Comments</span>
        <span className="av-comments-count">{openCount ? openCount + ' open' : comments.length ? 'all resolved' : 'none'}</span>
      </div>
      <div className="av-comments-new">
        {pendingAnchor && (
          <div className="stu-anchor-chip">
            <span className="nb-truncate" title={anchorLabel(pendingAnchor)}>Anchored: {anchorLabel(pendingAnchor)}</span>
            {onClearAnchor && <button type="button" aria-label="Clear anchor" onClick={onClearAnchor}>×</button>}
          </div>
        )}
        <textarea className="stu-ta" rows={3} placeholder={pendingAnchor ? 'Comment on the selection…' : 'Add a comment… (select text in the preview to anchor it)'} value={text} onChange={(e) => setText(e.target.value)} />
        <Button size="sm" variant="primary" disabled={!text.trim()} onClick={add}>Add comment</Button>
      </div>
      <div className="av-comments-list">
        {comments.length === 0 && <div className="stu-hint">No comments yet. In Preview, select text to anchor a note; in the editor, the current slide or element is the anchor.</div>}
        {comments.map((c) => (
          <div key={c.id} className={'av-comment' + (c.resolved ? ' is-resolved' : '') + (selectedId === c.id ? ' is-sel' : '')} onClick={() => onSelect?.(c)}>
            <div className="av-comment-top">
              <span className="av-comment-anchor">{anchorLabel(c.anchor)}</span>
              {c.resolved && <span className="av-comment-done">Resolved</span>}
            </div>
            <div className="av-comment-body">{c.body}</div>
            <div className="av-comment-actions" onClick={(e) => e.stopPropagation()}>
              <IconButton label={c.resolved ? 'Reopen' : 'Resolve'} icon={<Check size={13} />} onClick={() => toggle(c.id)} />
              {onAsk && <IconButton label="Ask Nimbus about this comment" icon={<MessageSquare size={13} />} onClick={() => onAsk(c)} />}
              <span className="nb-spacer" />
              <IconButton label="Delete comment" icon={<Trash2 size={13} />} onClick={() => remove(c.id)} />
            </div>
          </div>
        ))}
      </div>
    </aside>
  )
}
