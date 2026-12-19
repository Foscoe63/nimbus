// Text extraction for PDF, DOCX, PPTX, XLSX and EPUB using only built-ins (plus macOS PDFKit/Vision via swiftc).
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import zlib from 'zlib'
import { WorkerPool } from '../services/workerPool'

export const DOC_EXT = new Set(['.pdf', '.docx', '.pptx', '.xlsx', '.epub'])

// ZIP/OOXML/EPUB parsing runs in a worker thread (electron/workers/doc.cjs); direct parsing below is the fallback.
const docWorkerPool = new WorkerPool('doc.cjs', { size: 2, timeoutMs: 120000 })
let docWorkerUnavailable = false

function trimText(s: string, max = 180000): string {
  return s
    .replace(/\r/g, '')
    .replace(/ +/g, ' ')
    .replace(/ +\n/g, '\n')
    .replace(/\n +/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max)
}

/** Minimal ZIP reader (central directory, stored/deflate) for OOXML/EPUB packages. */
function readZip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive')
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break
    const method = buf.readUInt16LE(off + 10)
    const csize = buf.readUInt32LE(off + 20)
    const usize = buf.readUInt32LE(off + 24)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8')
    off += 46 + nameLen + extraLen + commentLen
    if (usize > 50 * 1024 * 1024) continue
    try {
      if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue
      const ln = buf.readUInt16LE(localOff + 26)
      const le = buf.readUInt16LE(localOff + 28)
      const start = localOff + 30 + ln + le
      const raw = buf.subarray(start, start + csize)
      if (method === 0) out.set(name, raw)
      else if (method === 8) out.set(name, zlib.inflateRawSync(raw))
    } catch { /* skip member */ }
  }
  return out
}

// ---------------------------------------------------------------- XML helpers

const XML_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„',
  bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×', divide: '÷',
  euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  dagger: '†', Dagger: '‡', permil: '‰', prime: '′', Prime: '″', minus: '−', frac12: '½', frac14: '¼', frac34: '¾',
  szlig: 'ß', agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç',
  egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç',
  Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ',
  Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü',
}

/** Decode named and numeric XML/HTML entities in one pass, then Word's _xHHHH_ escapes for control chars. */
export function decodeXmlEntities(s: string): string {
  if (!s || (s.indexOf('&') < 0 && s.indexOf('_x') < 0)) return s
  const out = s.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);/g, (m, ent: string) => {
    if (ent.charCodeAt(0) === 35) {
      const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10)
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return m
      return String.fromCodePoint(cp)
    }
    const v = XML_ENTITIES[ent] ?? XML_ENTITIES[ent.toLowerCase()]
    return v !== undefined ? v : m
  })
  return out.replace(/_x([0-9A-Fa-f]{4})_/g, (m, hex: string) => {
    const cp = parseInt(hex, 16)
    if (cp === 0x0a) return '\n'
    if (cp === 0x09) return '\t'
    if (cp === 0x0d) return ''
    return cp >= 0x20 ? String.fromCharCode(cp) : m
  })
}

function stripTags(xml: string): string {
  return xml.replace(/<[^>]*>/g, '')
}

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out[m[1]] = m[2] !== undefined ? m[2] : (m[3] || '')
  return out
}

function parseRels(xml: string): Map<string, { target: string; type: string; external: boolean }> {
  const out = new Map<string, { target: string; type: string; external: boolean }>()
  for (const m of xml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const a = parseAttrs(m[1] || '')
    if (!a.Id || !a.Target) continue
    out.set(a.Id, { target: decodeXmlEntities(a.Target), type: a.Type || '', external: (a.TargetMode || '').toLowerCase() === 'external' })
  }
  return out
}

/** Resolve an OPC relationship target against a source part's directory (POSIX paths inside ZIPs). */
function resolveZipPath(baseDir: string, target: string): string {
  const clean = target.replace(/\\/g, '/')
  const joined = clean.startsWith('/') ? clean.slice(1) : (baseDir ? baseDir + '/' + clean : clean)
  const parts: string[] = []
  for (const seg of joined.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

/** Find balanced (possibly nested) <tag> blocks at the outermost level. Self-closing tags are skipped. */
function findBlocks(xml: string, tag: string): Array<{ start: number; end: number; inner: string }> {
  const out: Array<{ start: number; end: number; inner: string }> = []
  const re = new RegExp('<' + tag + '(?=[\\s/>])([^>]*)>|</' + tag + '>', 'g')
  let m: RegExpExecArray | null
  let depth = 0
  let start = -1
  let innerStart = -1
  while ((m = re.exec(xml))) {
    const full = m[0]
    if (full.startsWith('</')) {
      if (depth > 0) {
        depth--
        if (depth === 0 && start >= 0) {
          out.push({ start, end: re.lastIndex, inner: xml.slice(innerStart, m.index) })
          start = -1
        }
      }
    } else if (!full.endsWith('/>')) {
      if (depth === 0) { start = m.index; innerStart = re.lastIndex }
      depth++
    }
  }
  return out
}

// ---------------------------------------------------------------- DOCX

const DOCX_RUN_RE = /<w:(t|tab|br|cr)\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:\1>)/g
const DOCX_P_RE = /<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g

/** Text of one <w:p>: joins <w:t> runs, converts <w:tab/> and <w:br/>; ignores paragraph properties (tab stops). */
function docxParagraphText(pXml: string): string {
  const content = pXml.replace(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/g, '')
  let out = ''
  const re = new RegExp(DOCX_RUN_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(content))) {
    if (m[1] === 't') out += decodeXmlEntities(stripTags(m[2] || ''))
    else if (m[1] === 'tab') out += '\t'
    else out += '\n'
  }
  return out
}

function docxSegmentParas(xml: string): string[] {
  const out: string[] = []
  const re = new RegExp(DOCX_P_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const text = docxParagraphText(m[1] || '')
    if (text.trim().length > 0) out.push(text.replace(/\n+$/, ''))
  }
  return out
}

function docxTableRows(tblInner: string): string[] {
  const rows: string[] = []
  for (const tr of findBlocks(tblInner, 'w:tr')) {
    const cells: string[] = []
    for (const tc of findBlocks(tr.inner, 'w:tc')) {
      const paras = docxSegmentParas(tc.inner).map((t) => t.replace(/[\t\n]+/g, ' ').trim()).filter((t) => t.length > 0)
      cells.push(paras.join(' '))
    }
    if (cells.some((c) => c.trim().length > 0)) rows.push(cells.join('\t'))
  }
  return rows
}

function extractDocx(zip: Map<string, Buffer>): string {
  const doc = zip.get('word/document.xml')?.toString('utf8') || ''
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(doc)
  const body = bodyMatch ? bodyMatch[1] : doc
  const lines: string[] = []
  const pushParas = (paras: string[]): void => { for (const p of paras) lines.push(p) }
  let pos = 0
  for (const tbl of findBlocks(body, 'w:tbl')) {
    if (tbl.start > pos) pushParas(docxSegmentParas(body.slice(pos, tbl.start)))
    const rows = docxTableRows(tbl.inner)
    if (rows.length) {
      if (lines.length && lines[lines.length - 1] !== '') lines.push('')
      lines.push(...rows)
      lines.push('')
    }
    pos = tbl.end
  }
  if (pos < body.length) pushParas(docxSegmentParas(body.slice(pos)))
  const parts = [lines.join('\n')]
  const hf = [...zip.keys()].filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n)).sort()
  for (const name of hf) {
    const xml = zip.get(name)?.toString('utf8') || ''
    const paras = docxSegmentParas(xml)
    if (paras.length) parts.push(paras.join('\n'))
  }
  return trimText(parts.join('\n'))
}

// ---------------------------------------------------------------- PPTX

function drawingText(xml: string): string {
  const withBreaks = xml
    .replace(/<a:br\b[^>]*\/>/g, '\n')
    .replace(/<a:tab\b[^>]*\/>/g, '\t')
    .replace(/<\/a:p>/g, '\n')
    .replace(/<\/a:tc>/g, '\t')
    .replace(/<\/a:tr>/g, '\n')
  return decodeXmlEntities(stripTags(withBreaks)).replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim()
}

function pptxTableRows(tblXml: string): string[] {
  const rows: string[] = []
  for (const tr of findBlocks(tblXml, 'a:tr')) {
    const cells: string[] = []
    for (const tc of findBlocks(tr.inner, 'a:tc')) {
      const paras: string[] = []
      for (const pm of tc.inner.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
        const text = decodeXmlEntities(stripTags(pm[1].replace(/<a:br\b[^>]*\/>/g, '\n'))).trim()
        if (text) paras.push(text.replace(/\s+/g, ' '))
      }
      cells.push(paras.join(' '))
    }
    if (cells.some((c) => c.length > 0)) rows.push(cells.join('\t'))
  }
  return rows
}

/** Slide text with DrawingML tables rendered as tab-separated rows in place (avoids table style ids leaking into text). */
function pptxSlideText(xml: string): string {
  const tables = findBlocks(xml, 'a:tbl')
  if (!tables.length) return drawingText(xml)
  let out = ''
  let pos = 0
  for (const tbl of tables) {
    out += drawingText(xml.slice(pos, tbl.start))
    const rows = pptxTableRows(tbl.inner)
    if (rows.length) out += '\n' + rows.join('\n') + '\n'
    pos = tbl.end
  }
  out += drawingText(xml.slice(pos))
  return out.replace(/\n{2,}/g, '\n').trim()
}

function pptxNotesText(xml: string): string {
  let cleaned = xml
    .replace(/<a:fld\b[^>]*type="slidenum"[^>]*>[\s\S]*?<\/a:fld>/g, '')
    .replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g, (shape) => {
      const ph = /<p:ph\b([^>]*?)\/?>/.exec(shape)
      if (!ph) return shape
      const a = parseAttrs(ph[1] || '')
      return a.type && ['sldNum', 'sldImg', 'hdr', 'ftr', 'dt'].includes(a.type) ? '' : shape
    })
  cleaned = cleaned.replace(/<a:fld\b[^>]*type="slidenum"[^>]*>[\s\S]*?<\/a:fld>/g, '')
  return drawingText(cleaned)
}

function slideNotesPart(zip: Map<string, Buffer>, slidePath: string): string | null {
  const dir = path.posix.dirname(slidePath)
  const base = path.posix.basename(slidePath)
  const relsXml = zip.get(dir + '/_rels/' + base + '.rels')?.toString('utf8') || ''
  for (const rel of parseRels(relsXml).values()) {
    if (rel.external || !rel.type.endsWith('/notesSlide')) continue
    const part = resolveZipPath(dir, rel.target)
    if (zip.has(part)) return part
  }
  return null
}

function extractPptx(zip: Map<string, Buffer>): string {
  const names = [...zip.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
  names.sort((a, b) => Number(a.match(/slide(\d+)/)?.[1] || 0) - Number(b.match(/slide(\d+)/)?.[1] || 0))
  const out: string[] = []
  names.forEach((n, i) => {
    const slideText = pptxSlideText(zip.get(n)!.toString('utf8'))
    out.push('--- Slide ' + (i + 1) + ' ---\n' + slideText)
    const notesPart = slideNotesPart(zip, n)
    if (notesPart) {
      const notes = pptxNotesText(zip.get(notesPart)!.toString('utf8'))
      if (notes) out.push('[Speaker notes]\n' + notes)
    }
  })
  return trimText(out.join('\n\n'))
}

// ---------------------------------------------------------------- XLSX

function xmlInlineText(xml: string): string {
  const cleaned = xml.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '')
  let out = ''
  for (const m of cleaned.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += decodeXmlEntities(m[1] || '')
  return out
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = []
  const re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) out.push(xmlInlineText(m[1] || ''))
  return out
}

function colNumber(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

function extractSheet(xml: string, shared: string[]): string {
  const out: string[] = []
  const sharedFormulas = new Map<string, string>()
  const reRow = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g
  let rm: RegExpExecArray | null
  while ((rm = reRow.exec(xml))) {
    const inner = rm[2] || ''
    const cells = new Map<number, string>()
    let nextCol = 1
    const reCell = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cm: RegExpExecArray | null
    while ((cm = reCell.exec(inner))) {
      const attrs = parseAttrs(cm[1] || '')
      const body = cm[2] || ''
      const ref = attrs.r || ''
      const refMatch = /^([A-Za-z]+)(\d+)$/.exec(ref)
      let col: number
      if (refMatch) { col = colNumber(refMatch[1]); nextCol = col + 1 }
      else { col = nextCol; nextCol += 1 }
      const type = attrs.t || ''
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)
      const isMatch = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)
      const raw = vMatch ? decodeXmlEntities(vMatch[1]) : ''
      let value = ''
      if (type === 's') value = raw !== '' && /^\d+$/.test(raw) ? (shared[Number(raw)] ?? raw) : raw
      else if (type === 'b') value = raw === '1' ? 'TRUE' : (raw === '0' ? 'FALSE' : raw)
      else if (type === 'inlineStr') value = isMatch ? xmlInlineText(isMatch[1]) : raw
      else if (type === 'str' || type === 'e' || type === 'd') value = raw
      else if (isMatch && !vMatch) value = xmlInlineText(isMatch[1])
      else value = raw

      let display = value
      const fMatch = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body)
      if (fMatch) {
        const fAttrs = parseAttrs(fMatch[1] || '')
        let formula = decodeXmlEntities(fMatch[2] || '').trim()
        if (fAttrs.t === 'shared' && fAttrs.si) {
          if (formula) sharedFormulas.set(fAttrs.si, formula)
          else formula = sharedFormulas.get(fAttrs.si) || ''
        }
        if (formula) display = '=' + formula + (value !== '' ? ' [' + value + ']' : '')
      }
      cells.set(col, display)
    }
    const cols = [...cells.keys()].filter((c) => (cells.get(c) || '').trim().length > 0)
    if (cols.length) {
      const width = Math.max(...cols)
      const row: string[] = []
      for (let c = 1; c <= width; c++) row.push(cells.get(c) || '')
      out.push(row.join('\t'))
    }
  }
  return out.join('\n')
}

function extractXlsx(zip: Map<string, Buffer>): string {
  const names = new Set(zip.keys())
  const shared = parseSharedStrings(zip.get('xl/sharedStrings.xml')?.toString('utf8') || '')
  const workbook = zip.get('xl/workbook.xml')?.toString('utf8') || ''
  const rels = parseRels(zip.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '')
  const sheets: Array<{ name: string; part: string }> = []
  for (const m of workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const a = parseAttrs(m[1] || '')
    const name = decodeXmlEntities(a.name || '')
    const rid = a['r:id'] || a.id || ''
    const rel = rels.get(rid)
    const part = rel && !rel.external ? resolveZipPath('xl', rel.target) : ''
    if (part && names.has(part)) sheets.push({ name: name || part, part })
  }
  const used = new Set(sheets.map((s) => s.part))
  const leftovers = [...names]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n) && !used.has(n))
    .sort((a, b) => Number(a.match(/sheet(\d+)/)?.[1] || 0) - Number(b.match(/sheet(\d+)/)?.[1] || 0))
  for (const part of leftovers) sheets.push({ name: path.posix.basename(part, '.xml'), part })
  const out: string[] = []
  for (const s of sheets) {
    const xml = zip.get(s.part)?.toString('utf8') || ''
    out.push('--- Sheet: ' + s.name + ' ---\n' + extractSheet(xml, shared))
  }
  return trimText(out.join('\n\n'))
}

// ---------------------------------------------------------------- EPUB

function htmlText(xml: string): string {
  const cleaned = xml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section|article|pre)\s*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
  return decodeXmlEntities(stripTags(cleaned))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractEpub(zip: Map<string, Buffer>): string {
  const out: string[] = []
  for (const [name, b] of zip) {
    if (/\.(x?html?|htm)$/i.test(name)) out.push(htmlText(b.toString('utf8')))
  }
  return trimText(out.join('\n\n'))
}

// ---------------------------------------------------------------- PDF (macOS PDFKit + Vision OCR fallback)

const PDF_SWIFT = String.raw`import Foundation
import PDFKit
import CoreGraphics
import Vision

func resolvePages(_ doc: PDFDocument, _ spec: String) -> [Int] {
  let total = doc.pageCount
  if total <= 0 { return [] }
  if spec.isEmpty { return Array(0..<total) }
  var pages: [Int] = []
  for part in spec.split(separator: ",") {
    let bits = part.split(separator: "-").compactMap { Int($0) }
    if bits.count == 1 {
      if bits[0] >= 1 && bits[0] <= total { pages.append(bits[0] - 1) }
    } else if bits.count >= 2 {
      let a = max(1, bits[0])
      let b = min(total, bits[1])
      if a <= b { pages.append(contentsOf: Array((a - 1)...(b - 1))) }
    }
  }
  return pages
}

func pageText(_ page: PDFPage) -> String {
  guard let s = page.string else { return "" }
  return s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : s
}

func ocrPage(_ page: PDFPage) -> String {
  let bounds = page.bounds(for: .mediaBox)
  let scale: CGFloat = 2.0
  let width = Int((bounds.width * scale).rounded(.up))
  let height = Int((bounds.height * scale).rounded(.up))
  if width <= 0 || height <= 0 { return "" }
  let space = CGColorSpaceCreateDeviceRGB()
  guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return "" }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
  ctx.saveGState()
  ctx.scaleBy(x: scale, y: scale)
  page.draw(with: .mediaBox, to: ctx)
  ctx.restoreGState()
  guard let cg = ctx.makeImage() else { return "" }
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  if #available(macOS 13.0, *) {
    request.automaticallyDetectsLanguage = true
  }
  let handler = VNImageRequestHandler(cgImage: cg, options: [:])
  do {
    try handler.perform([request])
  } catch {
    return ""
  }
  var lines: [String] = []
  if let results = request.results {
    for obs in results {
      if let top = obs.topCandidates(1).first {
        lines.append(top.string)
      }
    }
  }
  return lines.joined(separator: "\n")
}

let args = CommandLine.arguments
guard args.count > 1, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
  fputs("cannot open PDF\n", stderr)
  exit(2)
}
let pages = resolvePages(doc, args.count > 2 ? args[2] : "")
var out = ""
for i in pages {
  if let page = doc.page(at: i) {
    let text = pageText(page)
    if !text.isEmpty {
      out += "\n--- Page \(i + 1) ---\n" + text
    }
  }
}
if out.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
  for i in pages {
    if let page = doc.page(at: i) {
      let text = ocrPage(page).trimmingCharacters(in: .whitespacesAndNewlines)
      if !text.isEmpty {
        out += "\n--- Page \(i + 1) ---\n" + text
      }
    }
  }
}
print(out)
`

function pdfHelper(): { bin: string; src: string; hash: string } {
  const dir = path.join(os.tmpdir(), 'nimbus-helpers')
  const bin = path.join(dir, 'nimbus-pdf')
  const src = path.join(dir, 'nimbus-pdf.swift')
  const hash = createHash('sha256').update(PDF_SWIFT).digest('hex').slice(0, 16)
  return { bin, src, hash }
}

function runFile(cmd: string, args: string[], timeout = 60000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().slice(-500)))
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

async function extractPdf(file: string, pages?: string): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('PDF extraction requires macOS PDFKit')
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const bundled = resPath ? path.join(resPath, 'helpers', 'nimbus-pdf') : ''
  if (bundled && fs.existsSync(bundled)) {
    const r0 = await runFile(bundled, pages ? [file, pages] : [file], 180000)
    return trimText(r0.stdout)
  }
  const { bin, src, hash } = pdfHelper()
  const hf = path.join(path.dirname(bin), 'nimbus-pdf.hash')
  let cached = ''
  try { cached = fs.readFileSync(hf, 'utf8').trim() } catch { /* none */ }
  if (cached !== hash || !fs.existsSync(bin)) {
    fs.mkdirSync(path.dirname(bin), { recursive: true })
    fs.writeFileSync(src, PDF_SWIFT, 'utf8')
    await runFile('swiftc', ['-O', '-o', bin, src], 300000)
    try { fs.writeFileSync(hf, hash) } catch { /* ignore */ }
  }
  const r = await runFile(bin, pages ? [file, pages] : [file], 180000)
  return trimText(r.stdout)
}

export type DocKind = 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'epub'

export async function extractDocument(file: string, opts?: { pages?: string; maxBytes?: number }): Promise<{ kind: DocKind; text: string }> {
  const ext = path.extname(file).toLowerCase()
  if (!DOC_EXT.has(ext)) throw new Error('Unsupported document type: ' + ext)
  const maxBytes = opts?.maxBytes || 25 * 1024 * 1024
  const st = fs.statSync(file)
  if (st.size > maxBytes) throw new Error('Document is too large (' + st.size + ' bytes)')
  // PDF text/OCR already runs in the external nimbus-pdf helper process (never blocks main).
  if (ext === '.pdf') return { kind: 'pdf', text: await extractPdf(file, opts?.pages) }
  if (!docWorkerUnavailable) {
    try {
      const r = await docWorkerPool.request<{ kind: DocKind; text: string }>('extractDocument', { file, ext, maxBytes })
      if (r && typeof r.text === 'string' && r.kind) return { kind: r.kind, text: r.text }
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code === 'WORKER_NOT_FOUND') docWorkerUnavailable = true
      else if (code === 'WORKER_HANDLER_ERROR') throw new Error((e as Error).message)
      // worker crash/timeout: fall through to direct parsing on the main thread
    }
  }
  const zip = readZip(fs.readFileSync(file))
  if (ext === '.docx') return { kind: 'docx', text: extractDocx(zip) }
  if (ext === '.pptx') return { kind: 'pptx', text: extractPptx(zip) }
  if (ext === '.xlsx') return { kind: 'xlsx', text: extractXlsx(zip) }
  return { kind: 'epub', text: extractEpub(zip) }
}
