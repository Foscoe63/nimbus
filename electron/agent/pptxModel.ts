// SlidesDoc -> .pptx buffer (pure Node module, no electron imports; tested in tests/run.mjs).
import PptxGenJS from 'pptxgenjs'
import { normalizeSlidesDoc } from '../../shared/artifactStudio'

function hex(c: string | undefined, fallback: string): string {
  const s = String(c || '').trim()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.slice(1)
  if (/^#[0-9a-f]{3}$/i.test(s)) return s.slice(1).split('').map((x) => x + x).join('')
  return fallback
}

export async function buildPptxBuffer(raw: unknown, title = ''): Promise<Buffer> {
  const doc = normalizeSlidesDoc(raw, title)
  const Ctor = ((PptxGenJS as unknown as { default?: typeof PptxGenJS }).default ?? PptxGenJS) as typeof PptxGenJS
  const pptx = new Ctor()
  pptx.layout = 'LAYOUT_16x9'
  pptx.title = title || 'Nimbus presentation'
  pptx.author = 'Nimbus'
  const bg = hex(doc.theme.bg, '111111')
  const fg = hex(doc.theme.fg, 'F5F2EC')
  const accent = hex(doc.theme.accent, '007ECF')
  const muted = hex(doc.theme.muted, 'A39D91')
  doc.slides.forEach((s) => {
    const slide = pptx.addSlide()
    slide.background = { color: bg }
    if (s.layout === 'title') {
      if (s.kicker) slide.addText(s.kicker.toUpperCase(), { x: 0.6, y: 0.9, w: 8.8, h: 0.4, fontSize: 13, color: accent, charSpacing: 2 })
      slide.addText(s.title || '', { x: 0.6, y: 1.4, w: 8.8, h: 1.8, fontSize: 42, bold: true, color: fg, valign: 'middle' })
      if (s.body) slide.addText(s.body, { x: 0.6, y: 3.3, w: 8.8, h: 1.0, fontSize: 20, color: fg })
    } else if (s.layout === 'bullets') {
      slide.addText(s.title || '', { x: 0.6, y: 0.5, w: 8.8, h: 0.8, fontSize: 30, bold: true, color: fg })
      const items = s.bullets.length ? s.bullets : (s.body ? [s.body] : [])
      slide.addText(items.map((b) => ({ text: b, options: { bullet: true, fontSize: 20, color: fg, breakLine: true } })), { x: 0.8, y: 1.6, w: 8.4, h: 3.4, valign: 'top' })
    } else if (s.layout === 'image') {
      if (s.title) slide.addText(s.title, { x: 0.6, y: 0.45, w: 8.8, h: 0.7, fontSize: 28, bold: true, color: fg })
      if (s.image && /^data:image\//i.test(s.image)) {
        try {
          slide.addImage({ data: s.image, x: 0.9, y: 1.3, w: 8.2, h: 3.7, sizing: { type: 'contain', w: 8.2, h: 3.7 } })
        } catch { /* skip an image pptxgenjs cannot decode */ }
      } else {
        slide.addText(s.body || 'Image', { x: 0.9, y: 1.3, w: 8.2, h: 3.7, fill: { color: accent, transparency: 65 }, color: fg, align: 'center', valign: 'middle', fontSize: 16 })
      }
      if (s.caption) slide.addText(s.caption, { x: 0.9, y: 5.1, w: 8.2, h: 0.4, fontSize: 13, color: muted })
    } else {
      if (s.kicker) slide.addText(s.kicker.toUpperCase(), { x: 0.6, y: 0.9, w: 8.8, h: 0.4, fontSize: 13, color: accent, charSpacing: 2 })
      if (s.title) slide.addText(s.title, { x: 0.6, y: 1.4, w: 8.8, h: 1.4, fontSize: 36, bold: true, color: fg })
      if (s.body) slide.addText(s.body, { x: 0.6, y: 3.0, w: 8.8, h: 1.8, fontSize: 20, color: fg })
    }
  })
  const out = await pptx.write({ outputType: 'nodebuffer' })
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer)
}
