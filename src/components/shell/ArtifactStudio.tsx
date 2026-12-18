import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, Image as ImageIcon, MessageSquare, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { Button, IconButton, Select, TextField } from '../common'
import { api } from '../../lib/api'
import {
  studioId,
  type ArtifactComment, type CommentAnchor, type DesignDoc, type DesignEl, type DesignElType, type SlideItem, type SlidesDoc
} from '../../../shared/artifactStudio'

/* ------------------------------ Slides editor ------------------------------ */

export function SlidesEditor({ doc, onChange, active, onActive }: {
  doc: SlidesDoc
  onChange(next: SlidesDoc): void
  active: number
  onActive(i: number): void
}) {
  const i = Math.min(Math.max(active, 0), doc.slides.length - 1)
  const slide = doc.slides[i]
  const patch = (p: Partial<SlideItem>): void => {
    onChange({ ...doc, slides: doc.slides.map((s, idx) => (idx === i ? { ...s, ...p } : s)) })
  }
  const setTheme = (k: keyof SlidesDoc['theme'], v: string): void => {
    onChange({ ...doc, theme: { ...doc.theme, [k]: v } })
  }
  const setSlides = (slides: SlideItem[], next = i): void => {
    onChange({ ...doc, slides })
    onActive(Math.max(0, Math.min(next, slides.length - 1)))
  }
  const addSlide = (): void => {
    const s: SlideItem = { id: studioId('s'), layout: 'title', kicker: '', title: 'New slide', body: '', bullets: [], notes: '' }
    const next = [...doc.slides.slice(0, i + 1), s, ...doc.slides.slice(i + 1)]
    setSlides(next, i + 1)
  }
  const dup = (): void => {
    const copy: SlideItem = { ...slide, id: studioId('s'), bullets: [...slide.bullets] }
    const next = [...doc.slides.slice(0, i + 1), copy, ...doc.slides.slice(i + 1)]
    setSlides(next, i + 1)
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
  return (
    <div className="stu">
      <div className="stu-side">
        <div className="stu-side-head">
          <span className="stu-side-title">Slides ({doc.slides.length})</span>
          <Button size="sm" icon={<Plus size={13} />} onClick={addSlide}>Add</Button>
        </div>
        <div className="stu-thumbs" role="listbox" aria-label="Slides">
          {doc.slides.map((s, idx) => (
            <button key={s.id} type="button" role="option" aria-selected={idx === i} className={'stu-thumb' + (idx === i ? ' is-on' : '')} onClick={() => onActive(idx)}>
              <span className="stu-thumb-n">{idx + 1}</span>
              <span className="stu-thumb-txt">
                <span className="nb-truncate">{s.title || 'Untitled slide'}</span>
                <span className="stu-thumb-sub">{s.layout}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="stu-main">
        {slide && (
          <>
            <div className="stu-bar">
              <Select size="sm" width={128} value={slide.layout} aria-label="Slide layout" onChange={(v) => patch({ layout: v as SlideItem['layout'] })}
                options={[{ value: 'title', label: 'Title' }, { value: 'bullets', label: 'Bullets' }, { value: 'image', label: 'Image' }, { value: 'blank', label: 'Blank' }]} />
              <span className="nb-spacer" />
              <IconButton label="Move slide up" icon={<ArrowUp size={14} />} disabled={i === 0} onClick={() => move(-1)} />
              <IconButton label="Move slide down" icon={<ArrowDown size={14} />} disabled={i >= doc.slides.length - 1} onClick={() => move(1)} />
              <IconButton label="Duplicate slide" icon={<Copy size={14} />} onClick={dup} />
              <IconButton label="Delete slide" icon={<Trash2 size={14} />} disabled={doc.slides.length <= 1} onClick={del} />
            </div>
            <div className="stu-form">
              <TextField label="Kicker" value={slide.kicker} onValueChange={(v) => patch({ kicker: v })} placeholder="Small label above the title" />
              <TextField label="Title" value={slide.title} onValueChange={(v) => patch({ title: v })} />
              {slide.layout === 'bullets' ? (
                <label className="stu-field">
                  <span>Bullets (one per line)</span>
                  <textarea className="stu-ta" rows={5} value={slide.bullets.join('\n')} onChange={(e) => patch({ bullets: e.target.value.split('\n') })} />
                </label>
              ) : (
                <label className="stu-field">
                  <span>{slide.layout === 'image' ? 'Alternate text' : 'Body'}</span>
                  <textarea className="stu-ta" rows={3} value={slide.body} onChange={(e) => patch({ body: e.target.value })} />
                </label>
              )}
              {slide.layout === 'image' && (
                <>
                  <div className="stu-inline">
                    <Button size="sm" icon={<ImageIcon size={13} />} onClick={() => void pickImage()}>Choose image…</Button>
                    {slide.image && <Button size="sm" variant="ghost" onClick={() => patch({ image: undefined })}>Remove image</Button>}
                  </div>
                  <TextField label="Caption" value={slide.caption || ''} onValueChange={(v) => patch({ caption: v })} />
                </>
              )}
              <label className="stu-field">
                <span>Speaker notes</span>
                <textarea className="stu-ta" rows={2} value={slide.notes} onChange={(e) => patch({ notes: e.target.value })} />
              </label>
              <div className="stu-colors">
                <label className="stu-color"><span>Background</span><input type="color" value={doc.theme.bg} onChange={(e) => setTheme('bg', e.target.value)} /></label>
                <label className="stu-color"><span>Text</span><input type="color" value={doc.theme.fg} onChange={(e) => setTheme('fg', e.target.value)} /></label>
                <label className="stu-color"><span>Accent</span><input type="color" value={doc.theme.accent} onChange={(e) => setTheme('accent', e.target.value)} /></label>
              </div>
              <div className="stu-live" style={{ background: doc.theme.bg, color: doc.theme.fg }}>
                {slide.kicker && <div className="stu-live-kicker" style={{ color: doc.theme.accent }}>{slide.kicker}</div>}
                {slide.layout === 'title' && <><div className="stu-live-title">{slide.title || 'Your title here'}</div><div className="stu-live-body">{slide.body}</div></>}
                {slide.layout === 'bullets' && <><div className="stu-live-h2">{slide.title || 'Key points'}</div><ul>{slide.bullets.filter(Boolean).map((b, ix) => <li key={ix}>{b}</li>)}</ul></>}
                {slide.layout === 'image' && <><div className="stu-live-h2">{slide.title || 'Image'}</div><div className="stu-live-fig" style={slide.image ? { backgroundImage: 'url(' + slide.image + ')' } : undefined}>{!slide.image && 'Image'}</div>{slide.caption && <div className="stu-live-cap">{slide.caption}</div>}</>}
                {slide.layout === 'blank' && <><div className="stu-live-title">{slide.title || ''}</div><div className="stu-live-body">{slide.body}</div></>}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/* ------------------------------ Design editor ------------------------------ */

function elStyle(el: DesignEl, scale: number): CSSProperties {
  const s: CSSProperties = { position: 'absolute', left: el.x * scale, top: el.y * scale, width: el.w * scale, height: el.h * scale, boxSizing: 'border-box' }
  if (el.type === 'rect') { s.background = el.fill || '#e6effa'; s.borderRadius = (el.radius || 0) * scale }
  else if (el.type === 'ellipse') { s.background = el.fill || '#e6effa'; s.borderRadius = '9999px' }
  else if (el.type === 'button') {
    s.display = 'flex'; s.alignItems = 'center'; s.justifyContent = 'center'; s.textAlign = 'center'
    s.background = el.fill || '#007ecf'; s.color = el.color || '#ffffff'; s.borderRadius = (el.radius ?? 8) * scale
    s.fontSize = (el.fontSize || 15) * scale; s.fontWeight = el.weight || 600; s.padding = '0 ' + 8 * scale + 'px'; s.overflow = 'hidden'
  } else if (el.type === 'text') {
    s.color = el.color || '#181818'; s.fontSize = (el.fontSize || 16) * scale; s.fontWeight = el.weight || 400
    s.lineHeight = 1.25; s.whiteSpace = 'pre-wrap'; s.overflow = 'hidden'
  } else if (el.type === 'image' && el.image) {
    s.objectFit = 'cover'; s.borderRadius = (el.radius || 0) * scale
  }
  return s
}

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
  const scale = Math.min(1, 720 / Math.max(120, board.width))
  const stateRef = useRef({ doc, bi, scale })
  stateRef.current = { doc, bi, scale }
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  const el = selectedEl ? board.elements.find((e) => e.id === selectedEl) || null : null

  const patchBoard = (p: Partial<DesignDoc['artboards'][number]>): void => {
    onChange({ ...doc, artboards: doc.artboards.map((b, idx) => (idx === bi ? { ...b, ...p } : b)) })
  }
  const patchEl = (id: string, p: Partial<DesignEl>): void => {
    const st = stateRef.current
    const d = { ...st.doc, artboards: st.doc.artboards.map((b, idx) => (idx === st.bi ? { ...b, elements: b.elements.map((e) => (e.id === id ? { ...e, ...p } : e)) } : b)) }
    changeRef.current(d)
  }
  const addEl = (type: DesignElType): void => {
    const n = board.elements.length
    const base = { id: studioId('e'), type, x: 40 + (n % 5) * 16, y: 40 + (n % 7) * 16 }
    let e: DesignEl
    if (type === 'text') e = { ...base, w: 220, h: 34, text: 'New text', fontSize: 20, color: '#181818', weight: 600, radius: 0 }
    else if (type === 'button') e = { ...base, w: 140, h: 40, text: 'Button', fill: '#007ecf', color: '#ffffff', fontSize: 15, radius: 8, weight: 600 }
    else if (type === 'ellipse') e = { ...base, w: 110, h: 110, fill: '#e6effa', color: '#181818', radius: 9999, fontSize: 16, weight: 400 }
    else if (type === 'image') e = { ...base, w: 200, h: 130, image: undefined, radius: 8 }
    else e = { ...base, w: 160, h: 100, fill: '#e6effa', radius: 8 }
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
        const e: DesignEl = { id: studioId('e'), type: 'image', x: 40, y: 40, w, h, image: img.data, radius: 8 }
        patchBoard({ elements: [...board.elements, e] })
        onSelectEl(e.id)
      }
    } catch { /* canceled */ }
  }
  const deleteEl = (id: string): void => {
    patchBoard({ elements: board.elements.filter((e) => e.id !== id) })
    onSelectEl(null)
  }
  const reorder = (dir: -1 | 1): void => {
    if (!el) return
    const arr = board.elements.slice()
    const idx = arr.findIndex((e) => e.id === el.id)
    const j = idx + dir
    if (idx < 0 || j < 0 || j >= arr.length) return
    const t = arr[idx]; arr[idx] = arr[j]; arr[j] = t
    patchBoard({ elements: arr })
  }
  const addBoard = (): void => {
    const b = { id: studioId('b'), name: 'Artboard ' + (doc.artboards.length + 1), width: 560, height: 360, background: '#ffffff', elements: [] as DesignEl[] }
    onChange({ ...doc, artboards: [...doc.artboards, b] })
    onActiveBoard(doc.artboards.length)
    onSelectEl(null)
  }
  const deleteBoard = (): void => {
    if (doc.artboards.length <= 1) return
    const next = doc.artboards.filter((_, idx) => idx !== bi)
    onChange({ ...doc, artboards: next })
    onActiveBoard(Math.max(0, Math.min(bi, next.length - 1)))
    onSelectEl(null)
  }

  const startDrag = (e: ReactPointerEvent, target: DesignEl, mode: 'move' | 'resize'): void => {
    e.stopPropagation()
    e.preventDefault()
    onSelectEl(target.id)
    const startX = e.clientX
    const startY = e.clientY
    const ox = target.x, oy = target.y, ow = target.w, oh = target.h
    const onMove = (ev: globalThis.PointerEvent): void => {
      const s = stateRef.current.scale
      const dx = (ev.clientX - startX) / s
      const dy = (ev.clientY - startY) / s
      if (mode === 'move') patchEl(target.id, { x: Math.round(ox + dx), y: Math.round(oy + dy) })
      else patchEl(target.id, { w: Math.max(20, Math.round(ow + dx)), h: Math.max(16, Math.round(oh + dy)) })
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  const num = (v: string, fallback: number): number => { const n = Number(v); return Number.isFinite(n) ? n : fallback }

  return (
    <div className="stu stu-design">
      <div className="stu-side">
        <div className="stu-side-head">
          <span className="stu-side-title">Artboards ({doc.artboards.length})</span>
          <Button size="sm" icon={<Plus size={13} />} onClick={addBoard}>Add</Button>
        </div>
        <div className="stu-thumbs" role="listbox" aria-label="Artboards">
          {doc.artboards.map((b, idx) => (
            <button key={b.id} type="button" role="option" aria-selected={idx === bi} className={'stu-thumb' + (idx === bi ? ' is-on' : '')} onClick={() => { onActiveBoard(idx); onSelectEl(null) }}>
              <span className="stu-thumb-n">{idx + 1}</span>
              <span className="stu-thumb-txt"><span className="nb-truncate">{b.name}</span><span className="stu-thumb-sub">{b.width} × {b.height}</span></span>
            </button>
          ))}
        </div>
        <div className="stu-panel">
          <div className="stu-sec-title">Artboard</div>
          <TextField label="Name" value={board.name} onValueChange={(v) => patchBoard({ name: v })} />
          <div className="stu-grid2">
            <TextField label="Width" type="number" value={String(board.width)} onValueChange={(v) => patchBoard({ width: Math.max(120, num(v, board.width)) })} />
            <TextField label="Height" type="number" value={String(board.height)} onValueChange={(v) => patchBoard({ height: Math.max(120, num(v, board.height)) })} />
          </div>
          <label className="stu-color"><span>Background</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(board.background) ? board.background : '#ffffff'} onChange={(e) => patchBoard({ background: e.target.value })} /></label>
          <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} disabled={doc.artboards.length <= 1} onClick={deleteBoard}>Delete artboard</Button>
        </div>
      </div>
      <div className="stu-main">
        <div className="stu-bar">
          <Button size="sm" onClick={() => addEl('text')}>+ Text</Button>
          <Button size="sm" onClick={() => addEl('button')}>+ Button</Button>
          <Button size="sm" onClick={() => addEl('rect')}>+ Rect</Button>
          <Button size="sm" onClick={() => addEl('ellipse')}>+ Ellipse</Button>
          <Button size="sm" icon={<ImageIcon size={13} />} onClick={() => void pickImageFor(null, 200, 130)}>+ Image</Button>
          <span className="nb-spacer" />
          <span className="stu-zoom">{Math.round(scale * 100)}%</span>
        </div>
        <div className="stu-canvas-wrap" onPointerDown={(e) => { if (e.target === e.currentTarget) onSelectEl(null) }}>
          <div className="stu-board" style={{ width: board.width * scale, height: board.height * scale, background: board.background }}
            onPointerDown={(e) => { if (e.target === e.currentTarget) onSelectEl(null) }}>
            {board.elements.map((e) => (
              <div key={e.id} className={'stu-el' + (selectedEl === e.id ? ' is-sel' : '')} style={elStyle(e, scale)} onClick={(ev) => { ev.stopPropagation(); onSelectEl(e.id) }} onPointerDown={(ev) => startDrag(ev, e, 'move')}>
                {e.type === 'image' ? (e.image ? <img src={e.image} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: (e.radius || 0) * scale, pointerEvents: 'none' }} /> : <span style={{ fontSize: 12, color: '#888' }}>Image</span>) :
                  e.type === 'text' || e.type === 'button' ? (e.text || (e.type === 'button' ? 'Button' : 'Text')) : null}
                {selectedEl === e.id && <span className="stu-handle" onPointerDown={(ev) => startDrag(ev, e, 'resize')} />}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="stu-side stu-props">
        <div className="stu-panel">
          <div className="stu-sec-title">{el ? 'Element' : 'Nothing selected'}</div>
          {el ? (
            <>
              <Select size="sm" value={el.type} aria-label="Element type" onChange={(v) => patchEl(el.id, { type: v as DesignElType })}
                options={[{ value: 'text', label: 'Text' }, { value: 'button', label: 'Button' }, { value: 'rect', label: 'Rectangle' }, { value: 'ellipse', label: 'Ellipse' }, { value: 'image', label: 'Image' }]} />
              {(el.type === 'text' || el.type === 'button') && (
                <label className="stu-field"><span>{el.type === 'button' ? 'Label' : 'Text'}</span><textarea className="stu-ta" rows={3} value={el.text || ''} onChange={(e) => patchEl(el.id, { text: e.target.value })} /></label>
              )}
              {el.type === 'image' && (
                <div className="stu-inline"><Button size="sm" icon={<ImageIcon size={13} />} onClick={() => void pickImageFor(el.id, el.w, el.h)}>Choose image…</Button></div>
              )}
              <div className="stu-grid2">
                <TextField label="X" type="number" value={String(el.x)} onValueChange={(v) => patchEl(el.id, { x: Math.round(num(v, el.x)) })} />
                <TextField label="Y" type="number" value={String(el.y)} onValueChange={(v) => patchEl(el.id, { y: Math.round(num(v, el.y)) })} />
                <TextField label="Width" type="number" value={String(el.w)} onValueChange={(v) => patchEl(el.id, { w: Math.max(10, Math.round(num(v, el.w))) })} />
                <TextField label="Height" type="number" value={String(el.h)} onValueChange={(v) => patchEl(el.id, { h: Math.max(10, Math.round(num(v, el.h))) })} />
              </div>
              {(el.type === 'text' || el.type === 'button') && (
                <div className="stu-grid2">
                  <TextField label="Font size" type="number" value={String(el.fontSize || 16)} onValueChange={(v) => patchEl(el.id, { fontSize: Math.max(8, num(v, el.fontSize || 16)) })} />
                  <TextField label="Weight" type="number" value={String(el.weight || 400)} onValueChange={(v) => patchEl(el.id, { weight: Math.max(100, Math.min(900, num(v, el.weight || 400))) })} />
                </div>
              )}
              <div className="stu-colors">
                {(el.type === 'text' || el.type === 'button') && <label className="stu-color"><span>Text color</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(el.color || '') ? el.color! : '#181818'} onChange={(e) => patchEl(el.id, { color: e.target.value })} /></label>}
                {(el.type === 'rect' || el.type === 'ellipse' || el.type === 'button') && <label className="stu-color"><span>Fill</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(el.fill || '') ? el.fill! : '#007ecf'} onChange={(e) => patchEl(el.id, { fill: e.target.value })} /></label>}
                {el.type !== 'ellipse' && el.type !== 'image' && <TextField label="Radius" type="number" value={String(el.radius || 0)} onValueChange={(v) => patchEl(el.id, { radius: Math.max(0, num(v, el.radius || 0)) })} />}
              </div>
              <div className="stu-inline">
                <IconButton label="Bring forward" icon={<ArrowUp size={14} />} onClick={() => reorder(1)} />
                <IconButton label="Send backward" icon={<ArrowDown size={14} />} onClick={() => reorder(-1)} />
                <span className="nb-spacer" />
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => deleteEl(el.id)}>Delete</Button>
              </div>
            </>
          ) : (
            <div className="stu-hint">Click an element on the canvas to edit its position, size, text and colors. Drag to move; drag the corner handle to resize.</div>
          )}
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

void RotateCcw
