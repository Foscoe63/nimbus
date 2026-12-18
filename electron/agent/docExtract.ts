// Text extraction for PDF, DOCX, PPTX, XLSX and EPUB using only built-ins (plus macOS PDFKit via swiftc).
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import zlib from 'zlib'

export const DOC_EXT = new Set(['.pdf', '.docx', '.pptx', '.xlsx', '.epub'])

function trimText(s: string, max = 180000): string {
  return s.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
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
      if (buf.readUInt32LE(localOff) !== 0x04034b50) continue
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

function xmlText(xml: string): string {
  return xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t').replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n').replace(/<\/a:p>/g, '\n').replace(/<\/row>/g, '\n').replace(/<\/c>/g, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
}

function extractDocx(zip: Map<string, Buffer>): string {
  const doc = zip.get('word/document.xml')?.toString('utf8') || ''
  const parts = [xmlText(doc)]
  for (const [name, b] of zip) {
    if (/^word\/(header|footer)\d*\.xml$/.test(name)) parts.push(xmlText(b.toString('utf8')))
  }
  return trimText(parts.join('\n'))
}

function extractPptx(zip: Map<string, Buffer>): string {
  const names = [...zip.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
  names.sort((a, b) => Number(a.match(/slide(\d+)/)?.[1] || 0) - Number(b.match(/slide(\d+)/)?.[1] || 0))
  return trimText(names.map((n, i) => '--- Slide ' + (i + 1) + ' ---\n' + xmlText(zip.get(n)!.toString('utf8'))).join('\n\n'))
}

function extractXlsx(zip: Map<string, Buffer>): string {
  const sharedXml = zip.get('xl/sharedStrings.xml')?.toString('utf8') || ''
  const shared: string[] = []
  for (const m of sharedXml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)) shared.push(xmlText(m[1]).trim())
  const sheets = [...zip.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()
  const out: string[] = []
  for (const n of sheets) {
    const xml = zip.get(n)!.toString('utf8')
    const rows: string[] = []
    for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = []
      for (const cm of rm[1].matchAll(/<c[^>]*?(?:\s+t="([^"]+)")?[^>]*>([\s\S]*?)<\/c>/g)) {
        const type = cm[1] || ''
        const vm = cm[2].match(/<v>([\s\S]*?)<\/v>/)
        const is = cm[2].match(/<is>([\s\S]*?)<\/is>/)
        let v = is ? xmlText(is[1]) : (vm ? vm[1] : '')
        if (type === 's' && /^\d+$/.test(v)) v = shared[Number(v)] ?? v
        cells.push(v.replace(/&amp;/g, '&'))
      }
      if (cells.some((c) => c.trim())) rows.push(cells.join('\t'))
    }
    out.push('--- ' + n.split('/').pop() + ' ---\n' + rows.join('\n'))
  }
  return trimText(out.join('\n\n'))
}

function extractEpub(zip: Map<string, Buffer>): string {
  const out: string[] = []
  for (const [name, b] of zip) {
    if (/\.(x?html?|htm)$/i.test(name)) out.push(xmlText(b.toString('utf8')))
  }
  return trimText(out.join('\n\n'))
}

const PDF_SWIFT = `import Foundation
import PDFKit
let args = CommandLine.arguments
guard args.count > 1, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else { fputs("cannot open PDF\\n", stderr); exit(2) }
let spec = args.count > 2 ? args[2] : ""
var pages: [Int] = []
if spec.isEmpty {
  pages = Array(0..<doc.pageCount)
} else {
  for part in spec.split(separator: ",") {
    let bits = part.split(separator: "-").compactMap { Int($0) }
    if bits.count == 1 { if bits[0] >= 1 && bits[0] <= doc.pageCount { pages.append(bits[0] - 1) } }
    else if bits.count >= 2 { let a = max(1, bits[0]); let b = min(doc.pageCount, bits[1]); if a <= b { pages.append(contentsOf: Array((a - 1)...(b - 1))) } }
  }
}
var out = ""
for i in pages {
  if let p = doc.page(at: i), let s = p.string, !s.isEmpty { out += "\\n--- Page \\(i + 1) ---\\n" + s }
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
  const r = await runFile(bin, pages ? [file, pages] : [file], 60000)
  return trimText(r.stdout)
}

export type DocKind = 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'epub'

export async function extractDocument(file: string, opts?: { pages?: string; maxBytes?: number }): Promise<{ kind: DocKind; text: string }> {
  const ext = path.extname(file).toLowerCase()
  if (!DOC_EXT.has(ext)) throw new Error('Unsupported document type: ' + ext)
  const st = fs.statSync(file)
  if (st.size > (opts?.maxBytes || 25 * 1024 * 1024)) throw new Error('Document is too large (' + st.size + ' bytes)')
  if (ext === '.pdf') return { kind: 'pdf', text: await extractPdf(file, opts?.pages) }
  const zip = readZip(fs.readFileSync(file))
  if (ext === '.docx') return { kind: 'docx', text: extractDocx(zip) }
  if (ext === '.pptx') return { kind: 'pptx', text: extractPptx(zip) }
  if (ext === '.xlsx') return { kind: 'xlsx', text: extractXlsx(zip) }
  return { kind: 'epub', text: extractEpub(zip) }
}
