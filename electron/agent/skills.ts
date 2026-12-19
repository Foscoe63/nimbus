// Skill discovery: <dir>/<skill>/SKILL.md with frontmatter name + description. No electron imports.
import fs from 'fs'
import path from 'path'
import type { SkillInfo } from '../../shared/types'
import type { SkillBundle } from './types'
import { parseFrontmatter } from './frontmatter'

export function discoverSkills(dirs: string[], disabled: string[]): SkillInfo[] {
  const out = new Map<string, SkillInfo>()
  for (const dir of dirs) {
    let entries: string[] = []
    try { entries = fs.readdirSync(dir) } catch { continue }
    for (const e of entries.sort()) {
      const skillFile = path.join(dir, e, 'SKILL.md')
      try {
        if (!fs.statSync(skillFile).isFile()) continue
        const { meta } = parseFrontmatter(fs.readFileSync(skillFile, 'utf8'))
        const name = meta.name || e
        if (out.has(name)) continue
        out.set(name, { id: e, name, description: meta.description || '', path: skillFile, source: 'user', enabled: !disabled.includes(name) && !disabled.includes(e) })
      } catch { /* not a skill folder */ }
    }
  }
  return Array.from(out.values())
}

export function slugifySkillName(name: string): string {
  const s = (name || '').toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-+|-+$/g, '')
  return s || 'skill'
}

function yamlScalar(v: string): string {
  return '"' + String(v || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ') + '"'
}

/** Render SKILL.md for a skill (frontmatter name + description, then body). */
function skillFileContent(name: string, description: string, body: string): string {
  const text = (body || '').trim()
  return '---\nname: ' + yamlScalar(name) + '\ndescription: ' + yamlScalar(description || '') + '\n---\n\n' + (text ? text + '\n' : '')
}

/** Create <root>/<slug>/SKILL.md (unique suffix on collision). Returns the written SKILL.md path. */
export function createSkillFile(root: string, input: { name: string; description: string; body: string }): string {
  const slug = slugifySkillName(input.name)
  fs.mkdirSync(root, { recursive: true })
  let dir = path.join(root, slug)
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, slug + '-' + i)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'SKILL.md')
  fs.writeFileSync(file, skillFileContent(input.name.trim() || slug, input.description || '', input.body || ''), 'utf8')
  return file
}

/** Copy a skill folder into root (unique suffix on collision), excluding .DS_Store. Returns dest SKILL.md path. */
export function copySkillFolder(srcDir: string, root: string): string {
  const baseName = slugifySkillName(path.basename(srcDir.replace(/\/+$/, '')))
  fs.mkdirSync(root, { recursive: true })
  let dir = path.join(root, baseName)
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, baseName + '-' + i)
  const copy = (src: string, dst: string): void => {
    const st = fs.statSync(src)
    if (st.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true })
      for (const e of fs.readdirSync(src)) { if (e !== '.DS_Store') copy(path.join(src, e), path.join(dst, e)) }
    } else if (st.isFile()) {
      fs.copyFileSync(src, dst)
    }
  }
  copy(srcDir, dir)
  return path.join(dir, 'SKILL.md')
}

/** True when folder is inside one of the known skills roots. */
export function isInsideSkillsRoot(folder: string, roots: string[]): boolean {
  const abs = path.resolve(folder)
  return roots.some((r) => { const root = path.resolve(r); return abs === root || abs.startsWith(root.endsWith(path.sep) ? root : root + path.sep) })
}

export function readSkill(dirs: string[], disabled: string[], name: string): SkillBundle | null {
  const want = name.toLowerCase()
  const s = discoverSkills(dirs, disabled).find((x) => x.enabled && (x.name.toLowerCase() === want || x.id.toLowerCase() === want))
  if (!s) return null
  const { meta, body } = parseFrontmatter(fs.readFileSync(s.path, 'utf8'))
  const dir = path.dirname(s.path)
  const files: string[] = []
  const walk = (d: string, depth: number): void => {
    if (depth > 3 || files.length > 60) return
    let es: fs.Dirent[] = []
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (e.name.startsWith('.')) continue
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs, depth + 1)
      else if (abs !== s.path) files.push(path.relative(dir, abs))
    }
  }
  walk(dir, 0)
  return { name: s.name, description: meta.description || s.description, body, dir, files }
}



/** A supporting file bundled inside a built-in skill folder. */
interface BuiltinSeedFile {
  /** Path relative to the skill folder (forward slashes only; no absolute paths or ".."). */
  path: string
  content: string
  /** Mark helper scripts executable on POSIX systems. */
  executable?: boolean
}

/** A built-in skill seed: SKILL.md plus supporting scripts/reference files written into the user skills root. */
interface BuiltinSkillSeed {
  dir: string
  name: string
  description: string
  body: string
  files: BuiltinSeedFile[]
  /** Bump when the seed content changes so previously seeded built-in folders can be upgraded. */
  version: number
}

const SEED_VERSION = 1
/** Marker written last in a seeded folder; hidden from skill discovery and readSkill bundles. */
const SEED_MARKER = '.nimbus-seed.json'

/**
 * Original built-in skills. Each folder is self-contained: the helper scripts use only the Python 3
 * standard library (or Node built-ins) and degrade gracefully when optional tools are unavailable.
 * Supporting files are written first and SKILL.md last, so a half-written folder is rewritten on the next run.
 */
const BUILTIN_SKILLS: BuiltinSkillSeed[] = [
  {
    dir: "office-documents",
    name: "office-documents",
    description: "Create, read, edit, validate and repair Word (.docx) documents: build from Markdown/JSON with styles, lists and tables, find/replace text across runs, append content, and check the OOXML package. Use for any Word document deliverable or .docx file.",
    version: SEED_VERSION,
    body: `# Word documents (.docx)

Use this skill when the user wants a Word document created, edited, read, inspected or repaired.

## Fast path (bundled helper)

\`scripts/docx.py\` uses only the Python 3 standard library (no pip installs) and works with \`/usr/bin/python3\` and any Python 3.7+. Run it from this skill folder (paths below are relative to the skill folder).

- Read a document: \`python3 scripts/docx.py read report.docx\` (add \`--json\` for structured blocks)
- Create from Markdown: \`python3 scripts/docx.py create out.docx --md draft.md --title "Quarterly report" --author "Name"\`
- Create from JSON: \`python3 scripts/docx.py create out.docx --json spec.json\`
- Replace text across runs: \`python3 scripts/docx.py replace out.docx --find "old" --replace "new" [--out out2.docx] [--first]\`
- Append content before the final section properties: \`python3 scripts/docx.py append out.docx --md more.md\` (or \`--text "Closing paragraph"\`)
- Update title/author metadata: \`python3 scripts/docx.py set-title out.docx --title "New title" --author "Name"\`
- Validate before delivering: \`python3 scripts/docx.py validate out.docx\` (exit code 0 means ZIP, XML, relationships and content types check out)

If \`python3\` is not available, build the same package layout with Node's built-in \`zlib\` (deflateRaw) and a small ZIP writer, or unzip an existing .docx, edit the XML parts, and re-zip. The package map is in \`reference/ooxml-docx.md\`.

## Creating a good document

1. Decide the structure first: title, one-line purpose, sections with headings, tables for tabular data, and a short closing or next-steps line. No filler.
2. Write the content as a small Markdown or JSON draft, then let the helper build the package.
3. Markdown input supports \`#\`/\`##\`/\`###\` headings, \`-\` and \`1.\` lists, \`|\` tables with a separator row, \`>\` quotes, fenced code blocks (monospace paragraphs), and \`**bold**\`, \`*italic*\` and inline code.
4. Use JSON when you need explicit control:

\`\`\`json
{
  "title": "Quarterly report",
  "author": "Finance",
  "blocks": [
    { "type": "title", "text": "Quarterly report" },
    { "type": "heading", "level": 2, "text": "Highlights" },
    { "type": "paragraph", "text": "Revenue grew 12% year over year." },
    { "type": "bullets", "items": ["North region led growth", { "text": "South region steady", "level": 1 }] },
    { "type": "numbers", "items": ["Confirm figures", "Send to leadership"] },
    { "type": "table", "header": ["Region", "Q1", "Q2"], "rows": [["North", "10", "12"], ["South", "8", "9"]] },
    { "type": "quote", "text": "Margin held steady." },
    { "type": "code", "text": "gross_margin = (revenue - cost) / revenue" },
    { "type": "pagebreak" }
  ]
}
\`\`\`

5. Always run \`validate\` on the generated file, then \`read\` it back to confirm text, order and tables.

## Editing a user-supplied document

- Do not regenerate from scratch when the user asked to edit their file: that destroys styles, headers, images and layout.
- \`replace\` joins runs inside each paragraph (\`w:t\` fragments), so words split across runs are still found. The replacement inherits the first run's formatting, and it covers body paragraphs, table cells, headers, footers, footnotes and endnotes. It reports how many occurrences it changed.
- \`append\` inserts new paragraphs/tables before the final \`w:sectPr\`, preserving page size, margins, headers and footers.
- For structural changes (images, footers, comments, new styles, columns), edit \`word/document.xml\` directly following \`reference/ooxml-docx.md\`, repack the ZIP, and validate.
- Keep every untouched ZIP entry intact. Rebuild the archive from the original entries; never drop media, themes or relationships. Keep entries STORED or DEFLATE with correct sizes in the local header.

## Reading and review

- \`read\` prints headings as Markdown, list items with markers, tables as tab-separated rows, and header/footer text. \`--json\` returns structured blocks plus core properties for post-processing (for example checking totals or extracting a section).
- Paragraphs inside tables are reported as table cells, not as duplicate body paragraphs.
- Text in \`w:delText\` (tracked deletions) is ignored; footnotes and comments are not included in the default read (open \`word/footnotes.xml\` or \`word/comments.xml\` when needed).
- When reporting contents back to the user, name the file path, number of sections/tables, and anything notable (tracked changes, unusual structure).

## Quality checklist

- [ ] Package has \`[Content_Types].xml\`, \`_rels/.rels\`, \`word/document.xml\` and \`word/_rels/document.xml.rels\`.
- [ ] All XML is well-formed; \`&\`, \`<\` and \`>\` are escaped in text.
- [ ] Every relationship target exists in the ZIP, and every main part has a content-type Override.
- [ ] Table header rows exist, column counts are consistent, and no required cell is empty.
- [ ] \`validate\` exits 0 and \`read\` shows the expected content in order.
- [ ] Tell the user the absolute output path and a one-line summary of the document.

## Common failure modes

- Word shows "unreadable content": usually a missing relationship, a missing content-type Override, out-of-order \`w:pPr\` children, or an unescaped \`&\`. Run \`validate\` and fix the reported part first.
- Text loses leading/trailing spaces: the \`w:t\` element needs \`xml:space="preserve"\` (the helper adds it automatically when needed).
- Document looks empty after append: the insertion landed after \`w:sectPr\` instead of before it. Re-create from the original and insert before \`<w:sectPr\`.
- Very large documents: keep generated content concise; for long reports, write Markdown first, then create once rather than appending dozens of single paragraphs.
`,
    files: [
      {
        path: "scripts/docx.py",
        executable: true,
        content: `#!/usr/bin/env python3
"""docx.py - create, read, edit and validate Word (.docx) files with only the Python standard library.

Subcommands: read, create, replace, append, set-title, validate.
Run with -h on any subcommand for options.
"""
import argparse
import datetime
import json
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as _xml_escape

W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
EP_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties'
CP_NS = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties'
DC_NS = 'http://purl.org/dc/elements/1.1/'
DCTERMS_NS = 'http://purl.org/dc/terms/'
XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance'
XML_NS = 'http://www.w3.org/XML/1998/namespace'

for _p, _u in (
    ('w', W_NS), ('r', R_NS), ('a', 'http://schemas.openxmlformats.org/drawingml/2006/main'),
    ('wp', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'),
    ('pic', 'http://schemas.openxmlformats.org/drawingml/2006/picture'),
    ('mc', 'http://schemas.openxmlformats.org/markup-compatibility/2006'),
    ('wps', 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'),
):
    ET.register_namespace(_p, _u)

XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n'
PAGE_W = 11906  # A4 in twips
PAGE_H = 16838
MARGIN = 1440
CONTENT_W = PAGE_W - 2 * MARGIN
BT = chr(96)


def esc(s):
    return _xml_escape(str(s))


def attr(s):
    return _xml_escape(str(s), {'"': '&quot;'})


def q(tag):
    return '{%s}%s' % (W_NS, tag)


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


# ---------------------------------------------------------------- XML fragments

def run_xml(text, bold=False, italic=False, code=False, size=None, color=None, underline=False):
    if text == '':
        return ''
    props = []
    if code:
        props.append('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>')
    if bold:
        props.append('<w:b/><w:bCs/>')
    if italic:
        props.append('<w:i/><w:iCs/>')
    if underline:
        props.append('<w:u w:val="single"/>')
    if color:
        props.append('<w:color w:val="%s"/>' % attr(color))
    if size:
        props.append('<w:sz w:val="%d"/><w:szCs w:val="%d"/>' % (size, size))
    rpr = '<w:rPr>%s</w:rPr>' % ''.join(props) if props else ''
    pad = ' xml:space="preserve"' if (text[:1].isspace() or text[-1:].isspace()) else ''
    return '<w:r>%s<w:t%s>%s</w:t></w:r>' % (rpr, pad, esc(text))


INLINE_RE = re.compile(r'(' + BT + r'[^' + BT + r']+' + BT + r'|\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__|\\*[^*\\n]+\\*|_[^_\\n]+_)')


def inline_runs(text, base_bold=False, base_italic=False):
    out = []
    pos = 0
    for m in INLINE_RE.finditer(text):
        if m.start() > pos:
            out.append(run_xml(text[pos:m.start()], bold=base_bold, italic=base_italic))
        tok = m.group(0)
        if tok.startswith(BT):
            out.append(run_xml(tok[1:-1], bold=base_bold, italic=base_italic, code=True))
        elif tok.startswith('**') or tok.startswith('__'):
            out.append(run_xml(tok[2:-2], bold=True, italic=base_italic))
        else:
            out.append(run_xml(tok[1:-1], bold=base_bold, italic=True))
        pos = m.end()
    if pos < len(text):
        out.append(run_xml(text[pos:], bold=base_bold, italic=base_italic))
    return ''.join(out)


def para_xml(runs, style=None, spacing_after=120, spacing_line=264, jc=None, shading=None, ind_left=None, ppr_extra=''):
    parts = []
    if style:
        parts.append('<w:pStyle w:val="%s"/>' % attr(style))
    if shading:
        parts.append('<w:shd w:val="clear" w:color="auto" w:fill="%s"/>' % attr(shading))
    if spacing_after is not None or spacing_line is not None:
        bits = []
        if spacing_after is not None:
            bits.append('w:after="%d"' % spacing_after)
        if spacing_line is not None:
            bits.append('w:line="%d" w:lineRule="auto"' % spacing_line)
        parts.append('<w:spacing %s/>' % ' '.join(bits))
    if ind_left is not None:
        parts.append('<w:ind w:left="%d"/>' % ind_left)
    if jc:
        parts.append('<w:jc w:val="%s"/>' % attr(jc))
    if ppr_extra:
        parts.append(ppr_extra)
    ppr = '<w:pPr>%s</w:pPr>' % ''.join(parts) if parts else ''
    return '<w:p>%s%s</w:p>' % (ppr, runs)


def cell_xml(text, width, header=False):
    runs = ''
    if text != '':
        runs = run_xml(text, bold=True, size=20) if header else inline_runs(text)
    return '<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/>%s</w:tcPr><w:p>%s%s</w:p></w:tc>' % (
        width, '<w:shd w:val="clear" w:color="auto" w:fill="DCE6F1"/>' if header else '',
        '<w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>', runs)


def table_xml(header, rows):
    ncols = len(header) if header else 0
    for r in rows:
        ncols = max(ncols, len(r))
    if ncols == 0:
        return ''
    width = CONTENT_W // ncols
    out = ['<w:tbl><w:tblPr><w:tblW w:w="%d" w:type="dxa"/>' % CONTENT_W,
           '<w:tblBorders>',
           '<w:top w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>',
           '<w:left w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>',
           '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>',
           '<w:right w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>',
           '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="C8C8C8"/>',
           '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="C8C8C8"/>',
           '</w:tblBorders>',
           '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>',
           '</w:tblPr><w:tblGrid>']
    out.extend('<w:gridCol w:w="%d"/>' % width for _ in range(ncols))
    out.append('</w:tblGrid>')

    def row_xml(cells, is_header):
        cells = list(cells) + [''] * (ncols - len(cells))
        trpr = '<w:trPr><w:tblHeader/></w:trPr>' if is_header else ''
        return '<w:tr>%s%s</w:tr>' % (trpr, ''.join(cell_xml(str(c), width, is_header) for c in cells[:ncols]))

    if header:
        out.append(row_xml(header, True))
    for r in rows:
        out.append(row_xml(r, False))
    out.append('</w:tbl>')
    return ''.join(out)


# ---------------------------------------------------------------- markdown / spec parsing

def split_table_row(line):
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|'):
        s = s[:-1]
    return [c.strip() for c in s.split('|')]


TABLE_SEP_RE = re.compile(r'^\\s*\\|?\\s*:?-{2,}:?\\s*(\\|\\s*:?-{2,}:?\\s*)*\\|?\\s*$')


def parse_markdown(text):
    blocks = []
    lines = text.replace('\\r\\n', '\\n').replace('\\r', '\\n').split('\\n')
    i = 0
    para_buf = []

    def flush_para():
        if para_buf:
            blocks.append({'type': 'paragraph', 'text': ' '.join(x.strip() for x in para_buf)})
            del para_buf[:]

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        if stripped.startswith(BT * 3):
            flush_para()
            fence = stripped[:3]
            code = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith(fence):
                code.append(lines[i])
                i += 1
            blocks.append({'type': 'code', 'text': '\\n'.join(code)})
            i += 1
            continue
        if not stripped:
            flush_para()
            i += 1
            continue
        m = re.match(r'^(#{1,6})\\s+(.*)$', stripped)
        if m:
            flush_para()
            blocks.append({'type': 'heading', 'level': len(m.group(1)), 'text': m.group(2).strip()})
            i += 1
            continue
        if re.match(r'^(---+|\\*\\*\\*+|___+)\\s*$', stripped):
            flush_para()
            blocks.append({'type': 'rule'})
            i += 1
            continue
        mb = re.match(r'^(\\s*)[-*+]\\s+(.*)$', line)
        if mb:
            flush_para()
            level = 1 if len(mb.group(1).replace('\\t', '    ')) >= 2 else 0
            items = [{'text': mb.group(2).strip(), 'level': level}]
            i += 1
            while i < len(lines):
                m2 = re.match(r'^(\\s*)[-*+]\\s+(.*)$', lines[i])
                if not m2:
                    break
                lv = 1 if len(m2.group(1).replace('\\t', '    ')) >= 2 else 0
                items.append({'text': m2.group(2).strip(), 'level': lv})
                i += 1
            blocks.append({'type': 'bullets', 'items': items})
            continue
        mn = re.match(r'^(\\s*)(\\d+)[.)]\\s+(.*)$', line)
        if mn:
            flush_para()
            items = [{'text': mn.group(3).strip(), 'level': 0}]
            i += 1
            while i < len(lines):
                m2 = re.match(r'^(\\s*)(\\d+)[.)]\\s+(.*)$', lines[i])
                if not m2:
                    break
                items.append({'text': m2.group(3).strip(), 'level': 0})
                i += 1
            blocks.append({'type': 'numbers', 'items': items})
            continue
        if stripped.startswith('>'):
            flush_para()
            quote = []
            while i < len(lines) and lines[i].strip().startswith('>'):
                quote.append(re.sub(r'^\\s*>\\s?', '', lines[i]))
                i += 1
            blocks.append({'type': 'quote', 'text': ' '.join(x.strip() for x in quote)})
            continue
        if stripped.startswith('|') and i + 1 < len(lines) and TABLE_SEP_RE.match(lines[i + 1]):
            flush_para()
            header = split_table_row(line)
            i += 2
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append(split_table_row(lines[i]))
                i += 1
            blocks.append({'type': 'table', 'header': header, 'rows': rows})
            continue
        para_buf.append(line)
        i += 1
    flush_para()
    return blocks


def normalize_items(items):
    out = []
    for it in items or []:
        if isinstance(it, dict):
            out.append({'text': str(it.get('text', '')), 'level': int(it.get('level', 0) or 0)})
        else:
            out.append({'text': str(it), 'level': 0})
    return out


def spec_blocks(spec):
    raw = spec.get('blocks')
    blocks = []
    for b in raw or []:
        if isinstance(b, str):
            blocks.append({'type': 'paragraph', 'text': b})
            continue
        t = str(b.get('type', 'paragraph')).lower()
        if t in ('heading', 'h'):
            blocks.append({'type': 'heading', 'level': int(b.get('level', 1) or 1), 'text': str(b.get('text', ''))})
        elif t == 'title':
            blocks.append({'type': 'title', 'text': str(b.get('text', ''))})
        elif t in ('bullets', 'bullet', 'ul'):
            blocks.append({'type': 'bullets', 'items': normalize_items(b.get('items', []))})
        elif t in ('numbers', 'numbered', 'ol'):
            blocks.append({'type': 'numbers', 'items': normalize_items(b.get('items', []))})
        elif t == 'table':
            blocks.append({'type': 'table', 'header': [str(x) for x in (b.get('header') or [])],
                           'rows': [[str(x) for x in r] for r in (b.get('rows') or [])]})
        elif t == 'code':
            blocks.append({'type': 'code', 'text': str(b.get('text', ''))})
        elif t == 'quote':
            blocks.append({'type': 'quote', 'text': str(b.get('text', ''))})
        elif t in ('pagebreak', 'page-break', 'page_break'):
            blocks.append({'type': 'pagebreak'})
        elif t == 'rule':
            blocks.append({'type': 'rule'})
        else:
            blocks.append({'type': 'paragraph', 'text': str(b.get('text', '')),
                           'bold': bool(b.get('bold')), 'italic': bool(b.get('italic'))})
    return blocks


# ---------------------------------------------------------------- part templates

def styles_xml():
    def heading(sid, name, size, color, before, after, outline):
        return ('<w:style w:type="paragraph" w:styleId="%s"><w:name w:val="%s"/><w:basedOn w:val="Normal"/>'
                '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/>'
                '<w:spacing w:before="%d" w:after="%d"/>'
                '<w:outlineLvl w:val="%d"/></w:pPr>'
                '<w:rPr><w:b/><w:bCs/><w:color w:val="%s"/><w:sz w:val="%d"/><w:szCs w:val="%d"/></w:rPr></w:style>'
                % (sid, name, before, after, outline, color, size, size))
    return (XML_DECL + '<w:styles xmlns:w="%s">' % W_NS +
            '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/>'
            '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>'
            '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
            '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
            '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>'
            '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:semiHidden/>'
            '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>'
            '<w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
            '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
            '<w:pPr><w:spacing w:before="0" w:after="240"/></w:pPr>'
            '<w:rPr><w:b/><w:bCs/><w:color w:val="1F2937"/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr></w:style>' +
            heading('Heading1', 'heading 1', 36, '1F2937', 320, 160, 0) +
            heading('Heading2', 'heading 2', 28, '374151', 260, 120, 1) +
            heading('Heading3', 'heading 3', 24, '4B5563', 220, 100, 2) +
            '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/>'
            '<w:pPr><w:spacing w:after="60"/><w:ind w:left="720" w:hanging="360"/></w:pPr></w:style>'
            '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
            '<w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="A6A6A6"/></w:pBdr>'
            '<w:spacing w:before="120" w:after="120" w:line="264" w:lineRule="auto"/><w:ind w:left="360"/></w:pPr>'
            '<w:rPr><w:i/><w:iCs/><w:color w:val="4B5563"/></w:rPr></w:style>'
            '</w:styles>')


def numbering_xml():
    return (XML_DECL + '<w:numbering xmlns:w="%s">' % W_NS +
            '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>'
            '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#8226;"/><w:lvlJc w:val="left"/>'
            '<w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr>'
            '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>'
            '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#8211;"/><w:lvlJc w:val="left"/>'
            '<w:pPr><w:tabs><w:tab w:val="num" w:pos="1440"/></w:tabs><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl>'
            '</w:abstractNum>'
            '<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>'
            '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>'
            '<w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>'
            '</w:abstractNum>'
            '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
            '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>'
            '</w:numbering>')


def settings_xml():
    return (XML_DECL + '<w:settings xmlns:w="%s">' % W_NS +
            '<w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/>'
            '<w:characterSpacingControl w:val="doNotCompress"/>'
            '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>'
            '</w:settings>')


def core_xml(title, author):
    stamp = now_iso()
    return (XML_DECL + '<cp:coreProperties xmlns:cp="%s" xmlns:dc="%s" xmlns:dcterms="%s" xmlns:xsi="%s">' % (CP_NS, DC_NS, DCTERMS_NS, XSI_NS) +
            '<dc:title>%s</dc:title><dc:creator>%s</dc:creator><cp:lastModifiedBy>%s</cp:lastModifiedBy>' % (esc(title), esc(author), esc(author)) +
            '<dcterms:created xsi:type="dcterms:W3CDTF">%s</dcterms:created>' % stamp +
            '<dcterms:modified xsi:type="dcterms:W3CDTF">%s</dcterms:modified>' % stamp +
            '</cp:coreProperties>')


def app_xml():
    return (XML_DECL + '<Properties xmlns="%s"><Application>Nimbus docx.py</Application></Properties>' % EP_NS)


def content_types_xml():
    overrides = [
        ('/word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'),
        ('/word/styles.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml'),
        ('/word/numbering.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml'),
        ('/word/settings.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml'),
        ('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'),
        ('/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml'),
    ]
    return (XML_DECL + '<Types xmlns="%s">' % CT_NS +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>' +
            ''.join('<Override PartName="%s" ContentType="%s"/>' % (n, t) for n, t in overrides) +
            '</Types>')


def root_rels_xml():
    return (XML_DECL + '<Relationships xmlns="%s">' % PKG_REL_NS +
            '<Relationship Id="rId1" Type="%s/officeDocument" Target="word/document.xml"/>' % R_NS +
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            '<Relationship Id="rId3" Type="%s" Target="docProps/app.xml"/>' % (R_NS + '/extended-properties') +
            '</Relationships>')


def document_rels_xml():
    return (XML_DECL + '<Relationships xmlns="%s">' % PKG_REL_NS +
            '<Relationship Id="rId1" Type="%s/styles" Target="styles.xml"/>' % R_NS +
            '<Relationship Id="rId2" Type="%s/numbering" Target="numbering.xml"/>' % R_NS +
            '<Relationship Id="rId3" Type="%s/settings" Target="settings.xml"/>' % R_NS +
            '</Relationships>')


def build_document_xml(blocks):
    body = []
    for b in blocks:
        t = b['type']
        if t == 'heading':
            lvl = max(1, min(6, int(b.get('level', 1))))
            style = 'Heading%d' % min(3, lvl)
            body.append(para_xml(inline_runs(b.get('text', '')), style=style, spacing_after=120))
        elif t == 'title':
            body.append(para_xml(inline_runs(b.get('text', '')), style='Title', spacing_after=240))
        elif t == 'paragraph':
            runs = inline_runs(b.get('text', ''), base_bold=bool(b.get('bold')), base_italic=bool(b.get('italic')))
            body.append(para_xml(runs, spacing_after=160))
        elif t == 'quote':
            body.append(para_xml(inline_runs(b.get('text', '')), style='Quote'))
        elif t in ('bullets', 'numbers'):
            num_id = 1 if t == 'bullets' else 2
            for it in b.get('items', []):
                text = it['text'] if isinstance(it, dict) else str(it)
                lvl = 1 if isinstance(it, dict) and int(it.get('level', 0) or 0) >= 1 else 0
                numpr = '<w:numPr><w:ilvl w:val="%d"/><w:numId w:val="%d"/></w:numPr>' % (lvl, num_id)
                ppr = ('<w:pStyle w:val="ListParagraph"/>' + numpr +
                       '<w:spacing w:after="60" w:line="264" w:lineRule="auto"/><w:ind w:left="%d" w:hanging="360"/>' % (720 + 720 * lvl))
                body.append('<w:p><w:pPr>%s</w:pPr>%s</w:p>' % (ppr, inline_runs(text)))
        elif t == 'table':
            body.append(table_xml(b.get('header') or [], [[str(c) for c in r] for r in (b.get('rows') or [])]))
            body.append(para_xml('', spacing_after=80, spacing_line=120))
        elif t == 'code':
            lines = b.get('text', '').split('\\n')
            for ln in lines:
                body.append(para_xml(run_xml(ln if ln else ' ', code=True, size=18, color='1F2937'), spacing_after=0, spacing_line=240,
                                     shading='F3F4F6', ind_left=360))
            body.append(para_xml('', spacing_after=80, spacing_line=120))
        elif t == 'rule':
            body.append('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr><w:spacing w:after="160"/></w:pPr></w:p>')
        elif t == 'pagebreak':
            body.append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
    if not body:
        body.append(para_xml(''))
    sect = ('<w:sectPr><w:pgSz w:w="%d" w:h="%d"/><w:pgMar w:top="%d" w:right="%d" w:bottom="%d" w:left="%d" '
            'w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/><w:docGrid w:linePitch="360"/></w:sectPr>'
            % (PAGE_W, PAGE_H, MARGIN, MARGIN, MARGIN, MARGIN))
    return XML_DECL + '<w:document xmlns:w="%s" xmlns:r="%s"><w:body>%s%s</w:body></w:document>' % (W_NS, R_NS, ''.join(body), sect)


def write_docx(path, blocks, title='', author=''):
    parts = [
        ('[Content_Types].xml', content_types_xml()),
        ('_rels/.rels', root_rels_xml()),
        ('word/document.xml', build_document_xml(blocks)),
        ('word/_rels/document.xml.rels', document_rels_xml()),
        ('word/styles.xml', styles_xml()),
        ('word/numbering.xml', numbering_xml()),
        ('word/settings.xml', settings_xml()),
        ('docProps/core.xml', core_xml(title, author)),
        ('docProps/app.xml', app_xml()),
    ]
    parent = os.path.dirname(os.path.abspath(path))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in parts:
            z.writestr(name, data.encode('utf-8'))
    os.replace(tmp, path)


# ---------------------------------------------------------------- reading

def para_text(p):
    out = []
    for node in p.iter():
        if node.tag == q('t'):
            out.append(node.text or '')
        elif node.tag == q('tab'):
            out.append('\\t')
        elif node.tag in (q('br'), q('cr')):
            out.append('\\n')
    return ''.join(out)


def cell_text(tc):
    texts = []
    for p in tc.iter(q('p')):
        t = para_text(p).strip()
        if t:
            texts.append(t.replace('\\n', ' ').replace('\\t', ' '))
    return ' '.join(texts)


def table_rows(tbl):
    rows = []
    for tr in tbl.findall(q('tr')):
        cells = [cell_text(tc) for tc in tr.findall(q('tc'))]
        if any(c.strip() for c in cells):
            rows.append(cells)
    return rows


def numbering_formats(zf):
    fmts = {}
    try:
        root = ET.fromstring(zf.read('word/numbering.xml'))
    except Exception:
        return fmts
    abstract = {}
    for an in root.findall(q('abstractNum')):
        aid = an.get(q('abstractNumId'))
        lvl = an.find(q('lvl'))
        fmt = None
        if lvl is not None:
            nf = lvl.find(q('numFmt'))
            if nf is not None:
                fmt = nf.get(q('val'))
        abstract[aid] = fmt
    for num in root.findall(q('num')):
        nid = num.get(q('numId'))
        ref = num.find(q('abstractNumId'))
        if ref is not None:
            fmts[nid] = abstract.get(ref.get(q('val')))
    return fmts


def style_from_p(p):
    ppr = p.find(q('pPr'))
    if ppr is None:
        return None, None
    ps = ppr.find(q('pStyle'))
    style = ps.get(q('val')) if ps is not None else None
    num = ppr.find(q('numPr'))
    num_id = None
    if num is not None:
        ni = num.find(q('numId'))
        if ni is not None:
            num_id = ni.get(q('val'))
    return style, num_id


def read_blocks_from_body(container, numfmts, counters):
    blocks = []
    for child in list(container):
        tag = child.tag
        if tag == q('p'):
            text = para_text(child).strip('\\n')
            style, num_id = style_from_p(child)
            if not text.strip():
                continue
            m = re.match(r'^Heading([1-9])$', style or '')
            if style == 'Title':
                blocks.append({'type': 'title', 'text': text})
            elif m or style in ('heading 1', 'heading 2', 'heading 3'):
                lvl = int(m.group(1)) if m else int((style or 'heading 1').split()[-1])
                blocks.append({'type': 'heading', 'level': lvl, 'text': text})
            elif num_id:
                fmt = numfmts.get(num_id)
                if fmt == 'decimal':
                    counters[num_id] = counters.get(num_id, 0) + 1
                    blocks.append({'type': 'numbers', 'items': [{'text': text, 'level': 0}], 'start': counters[num_id]})
                else:
                    blocks.append({'type': 'bullets', 'items': [{'text': text, 'level': 0}]})
            elif style == 'Quote':
                blocks.append({'type': 'quote', 'text': text})
            else:
                blocks.append({'type': 'paragraph', 'text': text})
        elif tag == q('tbl'):
            rows = table_rows(child)
            if rows:
                blocks.append({'type': 'table', 'header': rows[0], 'rows': rows[1:]})
        elif tag == q('sdt'):
            content = child.find(q('sdtContent'))
            if content is not None:
                blocks.extend(read_blocks_from_body(content, numfmts, counters))
    return blocks


def blocks_to_text(blocks):
    lines = []
    for b in blocks:
        t = b['type']
        if t == 'title':
            lines.append('# ' + b['text'])
        elif t == 'heading':
            lines.append('#' * max(1, min(6, int(b.get('level', 1)))) + ' ' + b['text'])
        elif t == 'paragraph':
            lines.append(b['text'])
        elif t == 'quote':
            lines.append('> ' + b['text'])
        elif t == 'bullets':
            for it in b['items']:
                lines.append(('- ' if int(it.get('level', 0)) == 0 else '  - ') + it['text'])
        elif t == 'numbers':
            lines.append('%d. %s' % (b.get('start', 1), b['items'][0]['text']))
        elif t == 'table':
            if b.get('header'):
                lines.append('\\t'.join(b['header']))
            for r in b.get('rows', []):
                lines.append('\\t'.join(r))
            lines.append('')
    return '\\n'.join(lines)


def cmd_read(args):
    with zipfile.ZipFile(args.file, 'r') as zf:
        names = set(zf.namelist())
        if 'word/document.xml' not in names:
            print('error: not a Word document (word/document.xml missing)', file=sys.stderr)
            return 1
        numfmts = numbering_formats(zf)
        doc = ET.fromstring(zf.read('word/document.xml'))
        body = doc.find(q('body'))
        blocks = read_blocks_from_body(body, numfmts, {}) if body is not None else []
        extras = {}
        for label, pattern in (('headers', r'^word/header\\d*\\.xml$'), ('footers', r'^word/footer\\d*\\.xml$')):
            found = []
            for n in sorted(names):
                if re.match(pattern, n):
                    try:
                        root = ET.fromstring(zf.read(n))
                    except Exception:
                        continue
                    for p in root.iter(q('p')):
                        t = para_text(p).strip()
                        if t:
                            found.append(t)
            if found:
                extras[label] = found
        core = {}
        if 'docProps/core.xml' in names:
            try:
                cp = ET.fromstring(zf.read('docProps/core.xml'))
                for el in cp:
                    tag = el.tag.split('}')[-1]
                    if tag in ('title', 'creator', 'subject', 'description', 'lastModifiedBy') and (el.text or '').strip():
                        core[tag] = el.text.strip()
            except Exception:
                pass
    if args.json:
        print(json.dumps({'core': core, 'blocks': blocks, 'headers': extras.get('headers', []), 'footers': extras.get('footers', [])}, indent=2, ensure_ascii=False))
        return 0
    parts = []
    if core.get('title'):
        parts.append('Title: ' + core['title'])
    if core.get('creator'):
        parts.append('Author: ' + core['creator'])
    if parts:
        parts.append('')
    text = blocks_to_text(blocks)
    if text:
        parts.append(text)
    if extras.get('headers'):
        parts.append('\\n[Headers]\\n' + '\\n'.join(extras['headers']))
    if extras.get('footers'):
        parts.append('\\n[Footers]\\n' + '\\n'.join(extras['footers']))
    print('\\n'.join(parts).strip())
    return 0


# ---------------------------------------------------------------- editing

def rewrite_zip(src, replacements, out):
    parent = os.path.dirname(os.path.abspath(out))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = out + '.tmp'
    with zipfile.ZipFile(src, 'r') as zin, zipfile.ZipFile(tmp, 'w') as zout:
        for info in zin.infolist():
            data = replacements.get(info.filename)
            if data is None:
                data = zin.read(info.filename)
            zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
            zi.compress_type = info.compress_type if info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) else zipfile.ZIP_DEFLATED
            zi.external_attr = info.external_attr
            zi.internal_attr = info.internal_attr
            zout.writestr(zi, data)
    os.replace(tmp, out)


def xml_bytes(root):
    body = ET.tostring(root, encoding='utf-8').decode('utf-8')
    return (XML_DECL + body).encode('utf-8')


def set_para_text(p, new_text):
    ts = list(p.iter(q('t')))
    if not ts:
        return False
    ts[0].text = new_text
    if new_text[:1].isspace() or new_text[-1:].isspace():
        ts[0].set('{%s}space' % XML_NS, 'preserve')
    for t in ts[1:]:
        t.text = ''
    return True


EDIT_PARTS = re.compile(r'^word/(document|header\\d*|footer\\d*|footnotes|endnotes)\\.xml$')


def cmd_replace(args):
    if args.find == '':
        print('error: --find must not be empty', file=sys.stderr)
        return 1
    out = args.out or args.file
    replacements = {}
    total = 0
    with zipfile.ZipFile(args.file, 'r') as zf:
        for n in zf.namelist():
            if not EDIT_PARTS.match(n):
                continue
            try:
                root = ET.fromstring(zf.read(n))
            except Exception:
                continue
            changed = False
            for p in root.iter(q('p')):
                ts = list(p.iter(q('t')))
                if not ts:
                    continue
                joined = ''.join(t.text or '' for t in ts)
                if args.find not in joined:
                    continue
                if args.first and total >= 1:
                    continue
                new_text = joined.replace(args.find, args.replace, 1) if args.first else joined.replace(args.find, args.replace)
                if new_text != joined:
                    set_para_text(p, new_text)
                    total += 1 if args.first else joined.count(args.find)
                    changed = True
            if changed:
                replacements[n] = xml_bytes(root)
    if not total:
        print('No occurrences of %r found; file not changed.' % args.find)
        return 0
    rewrite_zip(args.file, replacements, out)
    print('Replaced %d occurrence(s); wrote %s' % (total, out))
    return 0


def build_blocks_fragment(blocks):
    full = build_document_xml(blocks)
    m = re.search(r'<w:body>([\\s\\S]*)<w:sectPr\\b', full)
    return m.group(1) if m else ''


def cmd_append(args):
    if args.md:
        text = sys.stdin.read() if args.md == '-' else open(args.md, 'r', encoding='utf-8').read()
        blocks = parse_markdown(text)
    elif args.json:
        spec = json.loads(sys.stdin.read() if args.json == '-' else open(args.json, 'r', encoding='utf-8').read())
        blocks = spec_blocks(spec)
    elif args.text:
        blocks = [{'type': 'paragraph', 'text': args.text}]
    else:
        print('error: provide --md FILE, --json FILE or --text TEXT', file=sys.stderr)
        return 1
    out = args.out or args.file
    with zipfile.ZipFile(args.file, 'r') as zf:
        raw = zf.read('word/document.xml').decode('utf-8')
    insert = build_blocks_fragment(blocks)
    m = re.search(r'<w:sectPr\\b', raw)
    if m:
        raw = raw[:m.start()] + insert + raw[m.start():]
    else:
        idx = raw.rfind('</w:body>')
        if idx < 0:
            print('error: word/document.xml has no w:body element', file=sys.stderr)
            return 1
        raw = raw[:idx] + insert + raw[idx:]
    if not raw.lstrip().startswith('<?xml'):
        raw = XML_DECL + raw
    rewrite_zip(args.file, {'word/document.xml': raw.encode('utf-8')}, out)
    print('Appended %d block(s); wrote %s' % (len(blocks), out))
    return 0


def cmd_set_title(args):
    out = args.out or args.file
    replacements = {}
    with zipfile.ZipFile(args.file, 'r') as zf:
        names = set(zf.namelist())
        stamp = now_iso()
        raw = zf.read('docProps/core.xml').decode('utf-8') if 'docProps/core.xml' in names else core_xml('', '')
        if args.title is not None:
            if re.search(r'<dc:title>[\\s\\S]*?</dc:title>|<dc:title/>', raw):
                raw = re.sub(r'<dc:title>[\\s\\S]*?</dc:title>|<dc:title/>', lambda _m: '<dc:title>%s</dc:title>' % esc(args.title), raw)
            else:
                raw = raw.replace('</cp:coreProperties>', '<dc:title>%s</dc:title></cp:coreProperties>' % esc(args.title))
        if args.author is not None:
            if re.search(r'<dc:creator>[\\s\\S]*?</dc:creator>|<dc:creator/>', raw):
                raw = re.sub(r'<dc:creator>[\\s\\S]*?</dc:creator>|<dc:creator/>', lambda _m: '<dc:creator>%s</dc:creator>' % esc(args.author), raw)
            else:
                raw = raw.replace('</cp:coreProperties>', '<dc:creator>%s</dc:creator></cp:coreProperties>' % esc(args.author))
        raw = re.sub(r'<dcterms:modified[^>]*>[\\s\\S]*?</dcterms:modified>',
                     lambda _m: '<dcterms:modified xsi:type="dcterms:W3CDTF">%s</dcterms:modified>' % stamp, raw)
        replacements['docProps/core.xml'] = raw.encode('utf-8')
    rewrite_zip(args.file, replacements, out)
    print('Updated core properties; wrote ' + out)
    return 0


# ---------------------------------------------------------------- validation

def validate_file(path):
    errors = []
    warnings = []
    try:
        zf = zipfile.ZipFile(path, 'r')
    except Exception as e:
        return ['Not a readable ZIP archive: %s' % e], []
    with zf:
        bad = zf.testzip()
        if bad:
            errors.append('Corrupt ZIP member: ' + bad)
        names = set(zf.namelist())
        for req in ('[Content_Types].xml', '_rels/.rels', 'word/document.xml'):
            if req not in names:
                errors.append('Missing required part: ' + req)
        parsed = {}
        for n in sorted(names):
            if n.endswith('.xml') or n.endswith('.rels'):
                try:
                    parsed[n] = ET.fromstring(zf.read(n))
                except Exception as e:
                    errors.append('Malformed XML in %s: %s' % (n, e))
        for n, root in parsed.items():
            if not n.endswith('.rels'):
                continue
            if not root.tag.endswith('Relationships'):
                errors.append('%s: root element is not Relationships' % n)
            base = os.path.dirname(os.path.dirname(n))
            for rel in root:
                if not rel.tag.endswith('Relationship'):
                    continue
                if (rel.get('TargetMode') or '').lower() == 'external':
                    continue
                target = rel.get('Target') or ''
                if not target or target.startswith('#'):
                    continue
                target = target.split('#')[0]
                if target.startswith('/'):
                    resolved = target.lstrip('/')
                else:
                    resolved = os.path.normpath(os.path.join(base, target)).replace('\\\\', '/')
                if resolved not in names:
                    errors.append('Relationship %s in %s points to a missing part: %s' % (rel.get('Id'), n, resolved))
        ct = parsed.get('[Content_Types].xml')
        if ct is not None:
            defaults = set()
            overrides = set()
            for el in ct:
                tag = el.tag.split('}')[-1]
                if tag == 'Default':
                    defaults.add((el.get('Extension') or '').lower())
                elif tag == 'Override':
                    pn = (el.get('PartName') or '').lstrip('/')
                    overrides.add(pn)
                    if pn not in names:
                        warnings.append('Content-type override for a missing part: /' + pn)
            if 'word/document.xml' not in overrides:
                errors.append('Missing content-type override for /word/document.xml')
            for n in names:
                if n.endswith('/'):
                    continue
                base = os.path.basename(n)
                ext = base.rsplit('.', 1)[-1].lower() if '.' in base else ''
                if n not in overrides and ext not in defaults:
                    warnings.append('No content type declared for part: ' + n)
        if 'word/document.xml' in parsed and not parsed['word/document.xml'].tag.endswith('}document'):
            errors.append('word/document.xml root is not w:document')
    return errors, warnings


def cmd_validate(args):
    errors, warnings = validate_file(args.file)
    for w in warnings:
        print('warning: ' + w)
    if errors:
        for e in errors:
            print('error: ' + e, file=sys.stderr)
        print('INVALID: %d error(s), %d warning(s)' % (len(errors), len(warnings)))
        return 1
    print('OK: %s is a valid .docx package (%d warning(s))' % (args.file, len(warnings)))
    return 0


# ---------------------------------------------------------------- create

def cmd_create(args):
    title = args.title or ''
    author = args.author or ''
    if args.md is not None:
        raw = sys.stdin.read() if args.md == '-' else open(args.md, 'r', encoding='utf-8').read()
        blocks = parse_markdown(raw)
    elif args.json is not None:
        spec = json.loads(sys.stdin.read() if args.json == '-' else open(args.json, 'r', encoding='utf-8').read())
        title = args.title if args.title is not None else str(spec.get('title', '') or '')
        author = args.author if args.author is not None else str(spec.get('author', '') or '')
        blocks = spec_blocks(spec)
    elif args.text is not None:
        blocks = parse_markdown(args.text)
        if not title:
            title = args.text.split('\\n', 1)[0][:80]
    else:
        print('error: provide --md FILE, --json FILE or --text TEXT', file=sys.stderr)
        return 1
    write_docx(args.output, blocks, title, author)
    print('Wrote %s (%d block(s))' % (args.output, len(blocks)))
    return 0


def build_parser():
    p = argparse.ArgumentParser(prog='docx.py', description='Create, read, edit and validate Word .docx files (Python stdlib only).')
    sub = p.add_subparsers(dest='cmd')

    r = sub.add_parser('read', help='print document text (Markdown-ish, tables as TSV) or JSON')
    r.add_argument('file')
    r.add_argument('--json', action='store_true', help='emit structured JSON')
    r.set_defaults(func=cmd_read)

    c = sub.add_parser('create', help='create a new .docx from Markdown, JSON or plain text')
    c.add_argument('output')
    c.add_argument('--md', help='Markdown input file, or - for stdin')
    c.add_argument('--json', help='JSON spec file, or - for stdin')
    c.add_argument('--text', help='plain text input')
    c.add_argument('--title', help='document title (core properties)')
    c.add_argument('--author', help='document author (core properties)')
    c.set_defaults(func=cmd_create)

    rp = sub.add_parser('replace', help='find and replace text, including text split across runs')
    rp.add_argument('file')
    rp.add_argument('--find', required=True)
    rp.add_argument('--replace', default='')
    rp.add_argument('--out', help='output path (default: edit in place)')
    rp.add_argument('--first', action='store_true', help='replace only the first occurrence')
    rp.set_defaults(func=cmd_replace)

    ap = sub.add_parser('append', help='append Markdown/JSON/text blocks before the final section properties')
    ap.add_argument('file')
    ap.add_argument('--md', help='Markdown file, or - for stdin')
    ap.add_argument('--json', help='JSON spec file, or - for stdin')
    ap.add_argument('--text', help='paragraph text')
    ap.add_argument('--out', help='output path (default: edit in place)')
    ap.set_defaults(func=cmd_append)

    st = sub.add_parser('set-title', help='update core properties (title, author, modified date)')
    st.add_argument('file')
    st.add_argument('--title')
    st.add_argument('--author')
    st.add_argument('--out', help='output path (default: edit in place)')
    st.set_defaults(func=cmd_set_title)

    v = sub.add_parser('validate', help='check ZIP structure, XML well-formedness, relationships and content types')
    v.add_argument('file')
    v.set_defaults(func=cmd_validate)
    return p


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, 'func', None):
        parser.print_help()
        return 1
    try:
        return args.func(args)
    except BrokenPipeError:
        return 0
    except (zipfile.BadZipFile, KeyError, ET.ParseError, ValueError, OSError) as e:
        print('error: %s' % e, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
`
      },
      {
        path: "reference/ooxml-docx.md",
        content: `# DOCX package reference (WordprocessingML)

A .docx file is a ZIP archive of XML parts. Word is strict about relationships, content types and well-formed XML, and forgiving about missing optional formatting. When the bundled \`scripts/docx.py\` cannot express a change, edit the package directly using this map.

## Minimum viable package

\`\`\`
[Content_Types].xml          declares XML/rels defaults + an Override per part
_rels/.rels                  package relationships: officeDocument, core-properties, extended-properties
word/document.xml            main body: <w:document><w:body>...<w:sectPr/></w:body></w:document>
word/_rels/document.xml.rels relationships from document.xml to styles/numbering/settings/header/footer/image
word/styles.xml              paragraph/character/table styles (Normal, Heading1-3, Title, ListParagraph, Quote)
word/numbering.xml           bullet and numbered list definitions
word/settings.xml            compatibility mode and view settings
docProps/core.xml            title, creator, dates (Dublin Core + W3CDTF)
docProps/app.xml             application name
\`\`\`

Optional parts (add the file, a relationship in \`word/_rels/document.xml.rels\`, and a content-type Override): \`word/header1.xml\`, \`word/footer1.xml\`, \`word/footnotes.xml\`, \`word/endnotes.xml\`, \`word/comments.xml\`, \`word/media/image1.png\`, \`word/theme/theme1.xml\`.

## Relationships and content types

- Every part must be reachable through a relationship, except \`[Content_Types].xml\` and \`.rels\` files.
- Relationship ids (\`Id="rId1"\`) are scoped to the source part. \`word/_rels/document.xml.rels\` belongs to \`word/document.xml\`; targets are relative to \`word/\`.
- Relationship types used by Word: \`.../officeDocument\`, \`.../styles\`, \`.../numbering\`, \`.../settings\`, \`.../header\`, \`.../footer\`, \`.../image\`, \`.../hyperlink\`, \`.../footnotes\`, \`.../endnotes\`, \`.../comments\`, \`.../theme\` (prefix \`http://schemas.openxmlformats.org/officeDocument/2006/relationships\`), plus \`http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\`.
- \`[Content_Types].xml\` uses \`<Default Extension="xml" .../>\` for generic parts and \`<Override PartName="/word/document.xml" ContentType="..."/>\` for main parts. Missing overrides for main document, styles, headers, footers or images trigger repair prompts.
- Hyperlinks are relationships with \`TargetMode="External"\`; they are not package parts.

## Document body elements

Order inside \`<w:body>\`: block elements (\`w:p\`, \`w:tbl\`, \`w:sdt\`) followed by a single final \`w:sectPr\` (page size, margins, columns, headers/footers references).

### Paragraph

\`\`\`xml
<w:p>
  <w:pPr>
    <w:pStyle w:val="Heading1"/>
    <w:spacing w:before="240" w:after="120"/>
    <w:ind w:left="720" w:hanging="360"/>
    <w:jc w:val="left"/>
  </w:pPr>
  <w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Bold </w:t></w:r>
  <w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr><w:t>code()</w:t></w:r>
</w:p>
\`\`\`

- Schema order inside \`w:pPr\`: \`pStyle\`, \`keepNext\`, \`keepLines\`, \`pageBreakBefore\`, \`numPr\`, \`pBdr\`, \`shd\`, \`tabs\`, \`spacing\`, \`ind\`, \`jc\`, \`outlineLvl\`, \`rPr\`, \`sectPr\`. Wrong order can make Word complain.
- \`w:t\` strips leading/trailing spaces unless \`xml:space="preserve"\` is present.
- Line break inside a paragraph: \`<w:br/>\`; page break: \`<w:br w:type="page"/>\`; tab: \`<w:tab/>\`.
- List paragraphs reference \`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>\`; the \`w:numId\` resolves through \`word/numbering.xml\` (\`w:num\` → \`w:abstractNumId\` → \`w:lvl\`).
- Text boxes, images and drawings live in \`w:r/w:drawing\`, which also needs a relationship in \`document.xml.rels\` and a media file under \`word/media/\`. Prefer copying an existing image's XML structure when adding one.

### Table

\`\`\`xml
<w:tbl>
  <w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>...</w:tblBorders></w:tblPr>
  <w:tblGrid><w:gridCol w:w="4513"/><w:gridCol w:w="4513"/></w:tblGrid>
  <w:tr>
    <w:trPr><w:tblHeader/></w:trPr>
    <w:tc><w:tcPr><w:tcW w:w="4513" w:type="dxa"/></w:tcPr><w:p>...</w:p></w:tc>
  </w:tr>
</w:tbl>
\`\`\`

Every cell must contain at least one \`w:p\` (an empty \`<w:p/>\` is fine). Put at least one \`w:p\` after a table (between tables or before \`w:sectPr\`), otherwise adjacent tables merge in Word.

### Headers and footers

\`word/header1.xml\` has root \`<w:hdr xmlns:w="...">\` and \`word/footer1.xml\` has root \`<w:ftr xmlns:w="...">\`. Reference them from the final \`w:sectPr\`: \`<w:headerReference w:type="default" r:id="rId7"/>\` and add a \`header\` relationship to \`document.xml.rels\`. Page number fields: \`<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>\`.

### Core properties

\`docProps/core.xml\` root is \`cp:coreProperties\` with \`dc:title\`, \`dc:creator\`, \`cp:lastModifiedBy\`, \`dcterms:created\`, \`dcterms:modified\` (\`xsi:type="dcterms:W3CDTF"\`, UTC \`YYYY-MM-DDTHH:MM:SSZ\`).

## Escaping and text rules

- Escape \`&\`, \`<\`, \`>\` in text node content as \`&amp;\`, \`&lt;\`, \`&gt;\`; escape quotes in attributes. Numeric entities (\`&#8211;\`) are valid.
- Invalid XML 1.0 control characters (0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F) must be removed from text before writing. Word encodes some as \`_x000D_\`; avoid emitting them.
- When concatenating runs, a word split mid-token across runs (spell-check or revision artifacts) should be replaced at paragraph level by writing the combined text into the first \`w:t\` and emptying the others — that is what \`docx.py replace\` does.
- Tracked changes: \`<w:ins>\` and \`<w:del>\` wrap runs; deleted text is in \`<w:delText>\`. Only read \`w:t\` for final text unless you need revisions.

## Repacking safely

1. Extract to a scratch folder with \`unzip -q file.docx -d work\` (or Python \`zipfile\`).
2. Edit only the XML parts you need; keep every other part byte-for-byte.
3. Validate edited XML with \`python3 -c "import xml.etree.ElementTree as ET; ET.parse('work/word/document.xml')"\`.
4. Repack from inside \`work\` so paths are relative: \`cd work && zip -q -r -X ../out.docx '[Content_Types].xml' _rels docProps word\`.
5. Run \`python3 scripts/docx.py validate ../out.docx\` and \`read\` to confirm content and order.

## Validation checklist

- ZIP opens with \`zipfile.testzip()\` returning none.
- \`[Content_Types].xml\`, \`_rels/.rels\`, \`word/document.xml\` present.
- Every \`.xml\`/\`.rels\` part is well-formed; every internal relationship target exists (relative to its source part).
- Every non-default extension part has a content-type Override or Default; \`word/document.xml\` has an Override.
- Body ends with \`w:sectPr\`; no paragraph property children out of schema order.
- \`read\` shows the expected headings, paragraphs, tables (TSV) and headers/footers.
`
      },
    ]
  },
  {
    dir: "presentations",
    name: "presentations",
    description: "Create, read, edit and validate PowerPoint (.pptx) decks: themed title/bullets/section/table slides, speaker notes, find/replace, package validation. Use for slide decks, pitches and .pptx deliverables.",
    version: SEED_VERSION,
    body: `# PowerPoint decks (.pptx)

Use this skill when the user wants a presentation, slide deck, pitch or .pptx file created, edited, read or reviewed. For an in-app deck with charts and images, consider Nimbus's Artifact Studio slides first; use this skill for real .pptx deliverables and for editing decks the user already has.

## Fast path (bundled helper)

\`scripts/pptx.py\` uses only the Python 3 standard library (Python 3.7+, \`/usr/bin/python3\` on macOS). Run it from this skill folder.

- Create from a JSON spec: \`python3 scripts/pptx.py create deck.pptx --spec deck.json\` (add \`--title\`/\`--author\` to override)
- Read text, tables and notes: \`python3 scripts/pptx.py read deck.pptx\` (add \`--json\` for structured output)
- Replace text in slides and notes: \`python3 scripts/pptx.py replace deck.pptx --find "old" --replace "new" [--out deck2.pptx]\`
- Set speaker notes on existing slides: \`python3 scripts/pptx.py notes deck.pptx --set 2="Talking point one; short" --set 4="Closing ask" [--out deck2.pptx]\`
- Validate before delivering: \`python3 scripts/pptx.py validate deck.pptx\`

The script creates the full package: presentation, slide master, two layouts (Title Slide, Title and Content), theme, slides, speaker notes and notes master. It also works when \`python-pptx\` is unavailable; if \`python-pptx\` is installed and you need images or charts, you may use it, but validate the result the same way.

## Deck spec format

\`\`\`json
{
  "title": "Roadmap Review",
  "author": "Product team",
  "theme": {
    "bg": "#FFFFFF", "fg": "#111827", "accent": "#2563EB", "accent2": "#7C3AED",
    "muted": "#6B7280", "bg2": "#F3F4F6",
    "headingFont": "Calibri Light", "bodyFont": "Calibri"
  },
  "slides": [
    { "layout": "title", "title": "Roadmap Review", "subtitle": "Q3 planning", "notes": "Welcome; keep this under two minutes." },
    { "layout": "bullets", "title": "What changed", "bullets": ["Faster onboarding", { "text": "Fewer manual steps", "level": 1 }], "notes": "Stress the onboarding metric." },
    { "layout": "section", "title": "Next: Platform", "body": "Reliability first" },
    { "layout": "table", "title": "Targets", "header": ["Metric", "Now", "Target"], "rows": [["Activation", "62%", "75%"], ["Retention", "41%", "50%"]], "notes": "Source: Q2 dashboard." }
  ]
}
\`\`\`

- Layouts: \`title\`, \`section\`, \`bullets\` (also accepts \`body\` as a string or newline list) and \`table\`.
- Theme colors accept \`#RGB\`, \`#RRGGBB\` or bare hex. They populate \`theme1.xml\` (clrScheme + fontScheme) and are used for slide backgrounds, titles, accent bar and table header. Light accents automatically get dark text.
- Notes are plain text; newlines become separate notes paragraphs. Notes may also be a list of strings.
- Create several bullets per slide (3-5), one idea per slide, and put detail in the speaker notes instead of crowding the slide.

## Creating a good deck

1. Outline the narrative first: title → why it matters → 2-4 key points → detail/table → ask or next steps. Aim for 6-12 slides unless the user asks otherwise.
2. Keep slide titles as claims ("Activation rose to 62%"), not generic labels ("Metrics"). Keep bullets short (under about 12 words) and parallel in structure.
3. Choose a small, purposeful palette: background, ink, one accent, one secondary accent. Check contrast of text against background (the helper picks header text color automatically, but body text colors are taken from the theme).
4. Include speaker notes on talk tracks and on slides with dense data.
5. Create the deck, run \`validate\`, then \`read\` to confirm the slide order, bullets, tables and notes.
6. On macOS, render a visual check: \`qlmanage -t -s 900 -o preview deck.pptx\` produces a QuickLook thumbnail you can open with Read.

## Editing existing decks

- Keep the user's file intact unless they asked for in-place changes; use \`--out\` to write a new copy and report its path.
- \`replace\` joins runs per paragraph (\`a:t\` fragments), covers slides and notes, and keeps the first run's formatting. Verify the count it reports.
- \`notes\` updates the body placeholder of existing notes slides, or creates a new notes slide when the deck already has a notes master. If the deck has no notes master at all, the script returns a clear error: re-create the deck with \`create --spec\` (which builds a notes master) or add notes in PowerPoint.
- For images, charts, extra layouts or custom shapes, unzip the package and follow \`reference/pptx-ooxml.md\`: copy an existing shape or slide part, add relationships and content-type Overrides, repack, then validate.
- Theme changes: edit \`ppt/theme/theme1.xml\` (clrScheme/fontScheme) and keep the \`fmtScheme\` lists intact. Slides that hard-code \`srgbClr\` values will not follow the theme — prefer theme colors when authoring.

## Quality checklist

- [ ] \`validate\` exits 0: ZIP, XML, relationships, content types and slide list are consistent.
- [ ] \`read\` shows every slide in the intended order with the intended text and notes.
- [ ] Notes use the notes parts linked from their own slide relationships (numbering of notes slides does not have to match slide numbers).
- [ ] Text fits: titles under ~10 words, max 5-6 bullets, table columns readable.
- [ ] No empty placeholder text or lorem ipsum; numbers are consistent across slides and notes.
- [ ] Report the absolute output path, slide count and a two-line summary.

## Failure modes

- PowerPoint says it found a problem with content: check that \`presentation.xml\` \`sldIdLst\` relationship ids exist in \`presentation.xml.rels\`, that every slide has a layout relationship, and that each new part has a content-type Override. \`validate\` reports missing targets and overrides.
- Notes not showing on the expected slide: notes slide filenames are not tied to slide numbers; resolve them via \`ppt/slides/_rels/slideN.xml.rels\`.
- Table text overflows: reduce rows or shorten cell text; row height is fixed at 0.4 in by the helper, and slide space below the title is limited to about five rows.
- Fonts look different on another machine: the theme names fonts but does not embed them; use common fonts (Calibri, Arial, Helvetica Neue, Georgia) or tell the user which fonts are referenced.
- \`--set\` notes text containing \`=\` is fine (only the first \`=\` splits slide number from text); quote the argument in the shell when it contains spaces.
`,
    files: [
      {
        path: "scripts/pptx.py",
        executable: true,
        content: `#!/usr/bin/env python3
"""pptx.py - create, read, edit and validate PowerPoint (.pptx) decks with only the Python standard library.

Subcommands: read, create, replace, notes, validate.
Run with -h on any subcommand for options.
"""
import argparse
import datetime
import json
import math
import os
import posixpath
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as _xml_escape

A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main'
R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
EP_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties'
CP_NS = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties'
DC_NS = 'http://purl.org/dc/elements/1.1/'
DCTERMS_NS = 'http://purl.org/dc/terms/'
XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance'

for _p, _u in (('a', A_NS), ('p', P_NS), ('r', R_NS)):
    ET.register_namespace(_p, _u)

XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n'
NS_ATTRS = 'xmlns:a="%s" xmlns:r="%s" xmlns:p="%s"' % (A_NS, R_NS, P_NS)
SLIDE_CX = 12192000  # 13.333 in
SLIDE_CY = 6858000   # 7.5 in
EMU_IN = 914400
REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'


def esc(s):
    return _xml_escape(str(s))


def attr(s):
    return _xml_escape(str(s), {'"': '&quot;'})


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def a(tag):
    return '{%s}%s' % (A_NS, tag)


def p(tag):
    return '{%s}%s' % (P_NS, tag)


# ---------------------------------------------------------------- colours / theme

def hex6(value, fallback):
    s = str(value or '').strip().lstrip('#')
    if re.match(r'^[0-9a-fA-F]{6}$', s):
        return s.upper()
    if re.match(r'^[0-9a-fA-F]{3}$', s):
        return ''.join(c + c for c in s).upper()
    return fallback


def luminance(hex_color):
    vals = []
    for i in (0, 2, 4):
        c = int(hex_color[i:i + 2], 16) / 255.0
        vals.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2]


def contrast(a_hex, b_hex):
    la, lb = luminance(a_hex), luminance(b_hex)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def pick_text(bg_hex, light='FFFFFF', dark='111827'):
    return dark if contrast(bg_hex, light) < contrast(bg_hex, dark) else light


def normalize_theme(t):
    t = t or {}
    return {
        'bg': hex6(t.get('bg'), 'FFFFFF'),
        'fg': hex6(t.get('fg'), '111827'),
        'accent': hex6(t.get('accent'), '2563EB'),
        'accent2': hex6(t.get('accent2'), '7C3AED'),
        'muted': hex6(t.get('muted'), '6B7280'),
        'bg2': hex6(t.get('bg2'), 'F3F4F6'),
        'headingFont': str(t.get('headingFont') or t.get('heading') or 'Calibri Light')[:80],
        'bodyFont': str(t.get('bodyFont') or t.get('body') or 'Calibri')[:80],
    }


def theme_xml(theme):
    def clr(name, val):
        return '<a:%s><a:srgbClr val="%s"/></a:%s>' % (name, val, name)
    scheme = ''.join([
        clr('dk1', theme['fg']), clr('lt1', theme['bg']), clr('dk2', theme['fg']), clr('lt2', theme['bg2']),
        clr('accent1', theme['accent']), clr('accent2', theme['accent2']), clr('accent3', '0EA5E9'),
        clr('accent4', '10B981'), clr('accent5', 'F59E0B'), clr('accent6', 'EF4444'),
        clr('hlink', theme['accent']), clr('folHlink', theme['accent2']),
    ])
    solid_ph = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
    return (XML_DECL + '<a:theme %s name="Nimbus Theme"><a:themeElements>' % NS_ATTRS +
            '<a:clrScheme name="Nimbus">' + scheme + '</a:clrScheme>' +
            '<a:fontScheme name="Nimbus">' +
            '<a:majorFont><a:latin typeface="%s"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>' % attr(theme['headingFont']) +
            '<a:minorFont><a:latin typeface="%s"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>' % attr(theme['bodyFont']) +
            '</a:fontScheme>' +
            '<a:fmtScheme name="Nimbus">' +
            '<a:fillStyleLst>' + solid_ph * 3 + '</a:fillStyleLst>' +
            '<a:lnStyleLst>' + ('<a:ln w="9525">%s</a:ln>' % solid_ph) * 3 + '</a:lnStyleLst>' +
            '<a:effectStyleLst>' + '<a:effectStyle><a:effectLst/></a:effectStyle>' * 3 + '</a:effectStyleLst>' +
            '<a:bgFillStyleLst>' + solid_ph * 3 + '</a:bgFillStyleLst>' +
            '</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>')


# ---------------------------------------------------------------- shared fragments

SPTREE_HEAD = ('<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
               '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
               '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>')


def a_run(text, size=1800, bold=False, italic=False, color=None, font=None):
    attrs = ' lang="en-US" sz="%d" b="%d" i="%d" dirty="0"' % (int(size), 1 if bold else 0, 1 if italic else 0)
    fill = '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % color if color else ''
    latin = '<a:latin typeface="%s"/>' % attr(font) if font else ''
    return '<a:r><a:rPr%s>%s%s</a:rPr><a:t>%s</a:t></a:r>' % (attrs, fill, latin, esc(text))


def a_para(runs_xml, algn=None, bullet=None, lvl=0, size=1800, color=None, bold=False, font=None,
           space_before=0, space_after=600, ln_spc=None):
    attrs = []
    if algn:
        attrs.append('algn="%s"' % algn)
    children = ''
    if ln_spc:
        children += '<a:lnSpc><a:spcPct val="%d"/></a:lnSpc>' % int(ln_spc)
    if space_before:
        children += '<a:spcBef><a:spcPts val="%d"/></a:spcBef>' % int(space_before)
    if space_after:
        children += '<a:spcAft><a:spcPts val="%d"/></a:spcAft>' % int(space_after)
    if bullet:
        mar_l = 342900 + lvl * 342900
        indent = -285750 if lvl == 0 else -285750
        attrs.append('marL="%d" indent="%d"' % (mar_l, indent))
        children += '<a:buFont typeface="Arial"/><a:buChar char="%s"/>' % attr(bullet)
    else:
        children += '<a:buNone/>'
    fill = '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % color if color else ''
    latin = '<a:latin typeface="%s"/>' % attr(font) if font else ''
    defrpr = '<a:defRPr sz="%d" b="%d" dirty="0">%s%s</a:defRPr>' % (int(size), 1 if bold else 0, fill, latin)
    ppr = '<a:pPr%s>%s</a:pPr>' % ((' ' + ' '.join(attrs)) if attrs else '', children + defrpr)
    if not runs_xml:
        return '<a:p>%s<a:endParaRPr lang="en-US" sz="%d"/></a:p>' % (ppr, int(size))
    return '<a:p>%s%s</a:p>' % (ppr, runs_xml)


def text_shape(sid, name, x, y, cx, cy, paragraphs, ph=None, anchor='t', algn=None):
    ph_xml = ('<p:ph%s/>' % ph) if ph is not None else ''
    return ('<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            '<p:nvPr>%s</p:nvPr></p:nvSpPr>'
            '<p:spPr><a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm></p:spPr>'
            '<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="%s"><a:normAutofit/></a:bodyPr>'
            '<a:lstStyle/>%s</p:txBody></p:sp>'
            % (sid, attr(name), ph_xml, int(x), int(y), int(cx), int(cy), attr(anchor), ''.join(paragraphs)))


def accent_bar(sid, theme):
    return ('<p:sp><p:nvSpPr><p:cNvPr id="%d" name="Accent Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
            '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="54864"/></a:xfrm>'
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="%s"/></a:solidFill>'
            '<a:ln><a:noFill/></a:ln></p:spPr></p:sp>' % (sid, SLIDE_CX, theme['accent']))


def table_frame(sid, x, y, cx, cy, header, rows, theme):
    cols = max([len(header or [])] + [len(r) for r in rows]) if (header or rows) else 0
    if cols == 0:
        return ''
    col_w = cx // cols
    row_h = 365760
    total_h = row_h * ((1 if header else 0) + len(rows))
    cy = min(cy, max(row_h, total_h))

    def cell(text, is_header, row_idx):
        fill = theme['accent'] if is_header else (theme['bg2'] if row_idx % 2 == 1 else theme['bg'])
        txt = pick_text(fill) if is_header else theme['fg']
        runs = a_run(str(text), size=1400, bold=is_header, color=txt, font=theme['bodyFont'])
        para = ('<a:p><a:pPr algn="l"><a:buNone/></a:pPr>%s</a:p>' % runs) if str(text) != '' else '<a:p><a:endParaRPr lang="en-US"/></a:p>'
        border = ('<a:lnL w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="D1D5DB"/></a:solidFill><a:prstDash val="solid"/></a:lnL>'
                  '<a:lnR w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="D1D5DB"/></a:solidFill><a:prstDash val="solid"/></a:lnR>'
                  '<a:lnT w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="D1D5DB"/></a:solidFill><a:prstDash val="solid"/></a:lnT>'
                  '<a:lnB w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="D1D5DB"/></a:solidFill><a:prstDash val="solid"/></a:lnB>')
        return ('<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>%s</a:txBody><a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr">%s'
                '<a:solidFill><a:srgbClr val="%s"/></a:solidFill></a:tcPr></a:tc>' % (para, border, fill))

    def tr(cells, is_header, row_idx):
        cells = list(cells) + [''] * (cols - len(cells))
        return '<a:tr h="%d">%s</a:tr>' % (row_h, ''.join(cell(c, is_header, row_idx) for c in cells[:cols]))

    grid = ''.join('<a:gridCol w="%d"/>' % col_w for _ in range(cols))
    trs = ''
    row_idx = 0
    if header:
        trs += tr(header, True, 0)
        row_idx = 1
    for i, r in enumerate(rows):
        trs += tr(r, False, row_idx + i)
    tbl = ('<a:tbl><a:tblPr firstRow="%d" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>'
           '<a:tblGrid>%s</a:tblGrid>%s</a:tbl>' % (1 if header else 0, grid, trs))
    return ('<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="%d" name="Table %d"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>'
            '<p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></p:xfrm>'
            '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">%s</a:graphicData></a:graphic></p:graphicFrame>'
            % (sid, sid, int(x), int(y), int(cx), int(cy), tbl))


def slide_bg(theme):
    return ('<p:bg><p:bgPr><a:solidFill><a:srgbClr val="%s"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' % theme['bg'])


# ---------------------------------------------------------------- slide building

def normalize_bullets(slide):
    items = slide.get('bullets')
    if items is None and slide.get('body') is not None:
        body = slide.get('body')
        items = body.split('\\n') if isinstance(body, str) else body
    out = []
    for it in items or []:
        if isinstance(it, dict):
            out.append({'text': str(it.get('text', '')), 'level': int(it.get('level', 0) or 0)})
        else:
            out.append({'text': str(it), 'level': 0})
    return out


def build_slide_xml(slide, theme):
    layout = str(slide.get('layout', 'bullets')).lower()
    shapes = [accent_bar(2, theme)]
    sid = 3
    if layout == 'title':
        title = str(slide.get('title', ''))
        sub = str(slide.get('subtitle', slide.get('body', '')))
        shapes.append(text_shape(sid, 'Title 1', 838200, 1645920, 10515600, 1463040,
                                 [a_para(a_run(title, size=4400, bold=True, color=theme['fg'], font=theme['headingFont']),
                                         algn='l', space_after=0, ln_spc=95000)], ph=' type="ctrTitle"', anchor='b'))
        sid += 1
        shapes.append(text_shape(sid, 'Subtitle 2', 838200, 3246120, 10515600, 1097280,
                                 [a_para(a_run(sub, size=2000, color=theme['muted'], font=theme['bodyFont']),
                                         algn='l', space_after=0)], ph=' type="subTitle" idx="1"', anchor='t'))
    elif layout == 'section':
        title = str(slide.get('title', ''))
        sub = str(slide.get('subtitle', slide.get('body', '')))
        shapes.append(text_shape(sid, 'Title 1', 838200, 2194560, 10515600, 1371600,
                                 [a_para(a_run(title, size=4000, bold=True, color=theme['fg'], font=theme['headingFont']),
                                         algn='ctr', space_after=0)], ph=' type="ctrTitle"', anchor='b'))
        sid += 1
        shapes.append(text_shape(sid, 'Subtitle 2', 838200, 3657600, 10515600, 822960,
                                 [a_para(a_run(sub, size=2000, color=theme['accent'], font=theme['bodyFont']),
                                         algn='ctr', space_after=0)], ph=' type="subTitle" idx="1"', anchor='t'))
    elif layout == 'table':
        title = str(slide.get('title', ''))
        if title:
            shapes.append(text_shape(sid, 'Title 1', 838200, 365125, 10515600, 822960,
                                     [a_para(a_run(title, size=3000, bold=True, color=theme['fg'], font=theme['headingFont']),
                                             space_after=0)], ph=' type="title"', anchor='b'))
            sid += 1
        frame = table_frame(sid, 838200, 1463040, 10515600, 4663440,
                            [str(x) for x in (slide.get('header') or [])],
                            [[str(c) for c in r] for r in (slide.get('rows') or [])], theme)
        if frame:
            shapes.append(frame)
    else:  # bullets / default
        title = str(slide.get('title', ''))
        if title:
            shapes.append(text_shape(sid, 'Title 1', 838200, 365125, 10515600, 822960,
                                     [a_para(a_run(title, size=3000, bold=True, color=theme['fg'], font=theme['headingFont']),
                                             space_after=0)], ph=' type="title"', anchor='b'))
            sid += 1
        items = normalize_bullets(slide)
        paras = []
        for it in items:
            lvl = 0 if it['level'] <= 0 else 1
            paras.append(a_para(a_run(it['text'], size=2000 if lvl == 0 else 1600, color=theme['fg'], font=theme['bodyFont']),
                                bullet=('•' if lvl == 0 else '–'), lvl=lvl, space_before=200, space_after=500, size=2000 if lvl == 0 else 1600))
        if not paras:
            paras.append('<a:p><a:endParaRPr lang="en-US"/></a:p>')
        shapes.append(text_shape(sid, 'Content Placeholder 2', 838200, 1463040, 10515600, 4663440, paras,
                                 ph=' type="body" idx="1"', anchor='t'))
    sptree = SPTREE_HEAD + ''.join(shapes)
    return (XML_DECL + '<p:sld %s><p:cSld>%s<p:spTree>%s</p:spTree></p:cSld>'
            '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>' % (NS_ATTRS, slide_bg(theme), sptree))


def notes_paragraphs(text):
    lines = str(text).replace('\\r\\n', '\\n').split('\\n')
    out = []
    for ln in lines:
        if ln.strip() == '':
            out.append('<a:p><a:endParaRPr lang="en-US" sz="1200"/></a:p>')
        else:
            out.append('<a:p>%s</a:p>' % a_run(ln, size=1200))
    return out or ['<a:p><a:endParaRPr lang="en-US" sz="1200"/></a:p>']


def build_notes_slide_xml(text):
    img = ('<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>'
           '<p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/>'
           '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>')
    body = ('<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>'
            '<p:txBody><a:bodyPr/><a:lstStyle/>%s</p:txBody></p:sp>' % ''.join(notes_paragraphs(text)))
    return (XML_DECL + '<p:notes %s><p:cSld><p:spTree>%s%s%s</p:spTree></p:cSld>'
            '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>' % (NS_ATTRS, SPTREE_HEAD, img, body))


# ---------------------------------------------------------------- master / layout / theme-independent parts

def master_xml(theme):
    title = ('<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
             '<p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
             '<p:spPr><a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm></p:spPr>'
             '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>')
    body = ('<p:sp><p:nvSpPr><p:cNvPr id="3" name="Text Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>'
            '<p:spPr><a:xfrm><a:off x="838200" y="1825625"/><a:ext cx="10515600" cy="4351338"/></a:xfrm></p:spPr>'
            '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>')
    defs = ('<a:defRPr sz="2000" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
            '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr>')
    txstyles = ('<p:txStyles>'
                '<p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
                '<a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/>'
                '<a:defRPr sz="3200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
                '<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle>'
                '<p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
                '<a:spcBef><a:spcPct val="20000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/>' + defs + '</a:lvl1pPr></p:bodyStyle>'
                '<p:otherStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
                '<a:buNone/>' + defs + '</a:lvl1pPr></p:otherStyle>'
                '</p:txStyles>')
    return (XML_DECL + '<p:sldMaster %s><p:cSld>%s<p:spTree>%s%s%s</p:spTree></p:cSld>'
            '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" '
            'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
            '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483710" r:id="rId2"/></p:sldLayoutIdLst>'
            '%s</p:sldMaster>' % (NS_ATTRS, slide_bg(theme), SPTREE_HEAD, title, body, txstyles))


def layout_xml(kind):
    if kind == 'title':
        shapes = (
            '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            '<p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>'
            '<p:spPr><a:xfrm><a:off x="838200" y="1645920"/><a:ext cx="10515600" cy="1463040"/></a:xfrm></p:spPr>'
            '<p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>'
            '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            '<p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr>'
            '<p:spPr><a:xfrm><a:off x="838200" y="3246120"/><a:ext cx="10515600" cy="1097280"/></a:xfrm></p:spPr>'
            '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>')
        return (XML_DECL + '<p:sldLayout %s type="title" preserve="1"><p:cSld name="Title Slide"><p:spTree>%s%s</p:spTree></p:cSld>'
                '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>' % (NS_ATTRS, SPTREE_HEAD, shapes))
    shapes = (
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
        '<p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
        '<p:spPr><a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="822960"/></a:xfrm></p:spPr>'
        '<p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>'
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
        '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>'
        '<p:spPr><a:xfrm><a:off x="838200" y="1463040"/><a:ext cx="10515600" cy="4663440"/></a:xfrm></p:spPr>'
        '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>')
    return (XML_DECL + '<p:sldLayout %s type="obj" preserve="1"><p:cSld name="Title and Content"><p:spTree>%s%s</p:spTree></p:cSld>'
            '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>' % (NS_ATTRS, SPTREE_HEAD, shapes))


def notes_master_xml():
    img = ('<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>'
           '<p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>'
           '<p:spPr><a:xfrm><a:off x="381000" y="685800"/><a:ext cx="6096000" cy="3429000"/></a:xfrm></p:spPr>'
           '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>')
    body = ('<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
            '<p:nvPr><p:ph type="body" sz="quarter" idx="1"/></p:nvPr></p:nvSpPr>'
            '<p:spPr><a:xfrm><a:off x="685800" y="4343400"/><a:ext cx="5486400" cy="4114800"/></a:xfrm></p:spPr>'
            '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>')
    style = ('<p:notesStyle><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
             '<a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
             '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:notesStyle>')
    bg = '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>'
    return (XML_DECL + '<p:notesMaster %s><p:cSld>%s<p:spTree>%s%s%s</p:spTree></p:cSld>'
            '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" '
            'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>%s</p:notesMaster>'
            % (NS_ATTRS, bg, SPTREE_HEAD, img, body, style))


def rels_xml(rels):
    out = [XML_DECL + '<Relationships xmlns="%s">' % PKG_REL_NS]
    for rid, rtype, target in rels:
        out.append('<Relationship Id="%s" Type="%s" Target="%s"/>' % (rid, rtype, attr(target)))
    out.append('</Relationships>')
    return ''.join(out)


def core_xml(title, author):
    stamp = now_iso()
    return (XML_DECL + '<cp:coreProperties xmlns:cp="%s" xmlns:dc="%s" xmlns:dcterms="%s" xmlns:xsi="%s">' % (CP_NS, DC_NS, DCTERMS_NS, XSI_NS) +
            '<dc:title>%s</dc:title><dc:creator>%s</dc:creator><cp:lastModifiedBy>%s</cp:lastModifiedBy>' % (esc(title), esc(author), esc(author)) +
            '<dcterms:created xsi:type="dcterms:W3CDTF">%s</dcterms:created>' % stamp +
            '<dcterms:modified xsi:type="dcterms:W3CDTF">%s</dcterms:modified>' % stamp + '</cp:coreProperties>')


def app_xml(nslides):
    return (XML_DECL + '<Properties xmlns="%s"><Application>Nimbus pptx.py</Application><Slides>%d</Slides></Properties>' % (EP_NS, nslides))


def write_pptx(path, spec):
    theme = normalize_theme(spec.get('theme'))
    slides = spec.get('slides') or []
    if not isinstance(slides, list) or not slides:
        raise ValueError('spec must contain a non-empty "slides" array')
    title = str(spec.get('title') or (slides[0].get('title') if isinstance(slides[0], dict) else '') or 'Presentation')
    author = str(spec.get('author') or '')
    parts = {}
    overrides = [
        ('/ppt/presentation.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'),
        ('/ppt/slideMasters/slideMaster1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml'),
        ('/ppt/slideLayouts/slideLayout1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml'),
        ('/ppt/slideLayouts/slideLayout2.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml'),
        ('/ppt/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'),
        ('/ppt/presProps.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presProps+xml'),
        ('/ppt/viewProps.xml', 'application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml'),
        ('/ppt/tableStyles.xml', 'application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml'),
        ('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'),
        ('/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml'),
    ]
    parts['_rels/.rels'] = rels_xml([
        ('rId1', REL_BASE + '/officeDocument', 'ppt/presentation.xml'),
        ('rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'),
        ('rId3', REL_BASE + '/extended-properties', 'docProps/app.xml'),
    ])
    parts['docProps/core.xml'] = core_xml(title, author)
    parts['docProps/app.xml'] = app_xml(len(slides))
    parts['ppt/theme/theme1.xml'] = theme_xml(theme)
    parts['ppt/slideMasters/slideMaster1.xml'] = master_xml(theme)
    parts['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = rels_xml([
        ('rId1', REL_BASE + '/slideLayout', '../slideLayouts/slideLayout1.xml'),
        ('rId2', REL_BASE + '/slideLayout', '../slideLayouts/slideLayout2.xml'),
        ('rId3', REL_BASE + '/theme', '../theme/theme1.xml'),
    ])
    parts['ppt/slideLayouts/slideLayout1.xml'] = layout_xml('title')
    parts['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = rels_xml([('rId1', REL_BASE + '/slideMaster', '../slideMasters/slideMaster1.xml')])
    parts['ppt/slideLayouts/slideLayout2.xml'] = layout_xml('content')
    parts['ppt/slideLayouts/_rels/slideLayout2.xml.rels'] = rels_xml([('rId1', REL_BASE + '/slideMaster', '../slideMasters/slideMaster1.xml')])
    parts['ppt/presProps.xml'] = XML_DECL + '<p:presentationPr %s/>' % NS_ATTRS
    parts['ppt/viewProps.xml'] = (XML_DECL + '<p:viewPr %s><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>'
                                  '<p:slideViewPr><p:cSldViewPr><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale>'
                                  '<p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr>'
                                  '<p:gridSpacing cx="76200" cy="76200"/></p:viewPr>' % NS_ATTRS)
    parts['ppt/tableStyles.xml'] = XML_DECL + '<a:tblStyleLst %s def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>' % NS_ATTRS

    # slides + notes
    notes_slides = []  # (slide_no, notes_text)
    pres_rels = [
        ('rId1', REL_BASE + '/slideMaster', 'slideMasters/slideMaster1.xml'),
        ('rId2', REL_BASE + '/theme', 'theme/theme1.xml'),
    ]
    slide_rids = []
    for i, sl in enumerate(slides):
        if not isinstance(sl, dict):
            sl = {'layout': 'title', 'title': str(sl)}
        n = i + 1
        rid = 'rId%d' % len(pres_rels)
        pres_rels.append((rid, REL_BASE + '/slide', 'slides/slide%d.xml' % n))
        slide_rids.append(rid)
        layout = str(sl.get('layout', 'bullets')).lower()
        parts['ppt/slides/slide%d.xml' % n] = build_slide_xml(sl, theme)
        layout_file = 'slideLayout1.xml' if layout in ('title', 'section') else 'slideLayout2.xml'
        slide_rels = [('rId1', REL_BASE + '/slideLayout', '../slideLayouts/' + layout_file)]
        notes_text = sl.get('notes')
        if isinstance(notes_text, list):
            notes_text = '\\n'.join(str(x) for x in notes_text)
        if notes_text is not None and str(notes_text).strip() != '':
            notes_slides.append((n, str(notes_text)))
            k = len(notes_slides)
            slide_rels.append(('rId2', REL_BASE + '/notesSlide', '../notesSlides/notesSlide%d.xml' % k))
        parts['ppt/slides/_rels/slide%d.xml.rels' % n] = rels_xml(slide_rels)
        overrides.append(('/ppt/slides/slide%d.xml' % n, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'))

    if notes_slides:
        parts['ppt/notesMasters/notesMaster1.xml'] = notes_master_xml()
        parts['ppt/notesMasters/_rels/notesMaster1.xml.rels'] = rels_xml([('rId1', REL_BASE + '/theme', '../theme/theme1.xml')])
        overrides.append(('/ppt/notesMasters/notesMaster1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml'))
        for k, (slide_no, text) in enumerate(notes_slides, 1):
            parts['ppt/notesSlides/notesSlide%d.xml' % k] = build_notes_slide_xml(text)
            parts['ppt/notesSlides/_rels/notesSlide%d.xml.rels' % k] = rels_xml([
                ('rId1', REL_BASE + '/notesMaster', '../notesMasters/notesMaster1.xml'),
                ('rId2', REL_BASE + '/slide', '../slides/slide%d.xml' % slide_no),
            ])
            overrides.append(('/ppt/notesSlides/notesSlide%d.xml' % k, 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml'))
        notes_master_rid = 'rId%d' % len(pres_rels)
        pres_rels.append((notes_master_rid, REL_BASE + '/notesMaster', 'notesMasters/notesMaster1.xml'))
    else:
        notes_master_rid = None
    pres_rels.append(('rId%d' % len(pres_rels), REL_BASE + '/presProps', 'presProps.xml'))
    pres_rels.append(('rId%d' % len(pres_rels), REL_BASE + '/viewProps', 'viewProps.xml'))
    pres_rels.append(('rId%d' % len(pres_rels), REL_BASE + '/tableStyles', 'tableStyles.xml'))
    parts['ppt/_rels/presentation.xml.rels'] = rels_xml(pres_rels)

    notes_master_lst = ''
    if notes_master_rid:
        notes_master_lst = '<p:notesMasterIdLst><p:notesMasterId r:id="%s"/></p:notesMasterIdLst>' % notes_master_rid
    sld_ids = ''.join('<p:sldId id="%d" r:id="%s"/>' % (256 + i, rid) for i, rid in enumerate(slide_rids))
    parts['ppt/presentation.xml'] = (XML_DECL + '<p:presentation %s saveSubsetFonts="1">' % NS_ATTRS +
                                     '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
                                     notes_master_lst +
                                     '<p:sldIdLst>%s</p:sldIdLst>' % sld_ids +
                                     '<p:sldSz cx="%d" cy="%d"/><p:notesSz cx="6858000" cy="9144000"/>' % (SLIDE_CX, SLIDE_CY) +
                                     '<p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:defaultTextStyle>'
                                     '</p:presentation>')
    ct = (XML_DECL + '<Types xmlns="%s">' % CT_NS +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>' +
          ''.join('<Override PartName="%s" ContentType="%s"/>' % (n, t) for n, t in overrides) + '</Types>')
    parts['[Content_Types].xml'] = ct

    parent = os.path.dirname(os.path.abspath(path))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    order = ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml', 'ppt/presentation.xml',
             'ppt/_rels/presentation.xml.rels', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
             'ppt/slideLayouts/slideLayout1.xml', 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
             'ppt/slideLayouts/slideLayout2.xml', 'ppt/slideLayouts/_rels/slideLayout2.xml.rels',
             'ppt/theme/theme1.xml', 'ppt/presProps.xml', 'ppt/viewProps.xml', 'ppt/tableStyles.xml']
    ordered = [n for n in order if n in parts]
    ordered += [n for n in parts if n not in set(order) and n.startswith('ppt/slides/')]
    ordered += [n for n in parts if n not in set(order) and n.startswith('ppt/notes')]
    ordered += [n for n in parts if n not in ordered]
    tmp = path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in ordered:
            z.writestr(name, parts[name].encode('utf-8'))
    os.replace(tmp, path)


# ---------------------------------------------------------------- reading

def rels_map(zf, rels_path):
    out = {}
    try:
        root = ET.fromstring(zf.read(rels_path))
    except Exception:
        return out
    for rel in root:
        if rel.tag.endswith('Relationship'):
            out[rel.get('Id')] = rel.get('Target') or ''
    return out


def resolve_target(base_dir, target):
    if target.startswith('/'):
        return target.lstrip('/')
    return posixpath.normpath(posixpath.join(base_dir, target))


def slide_order(zf):
    """Return list of (slide_number, slide_part_path) in presentation order."""
    names = set(zf.namelist())
    try:
        pres = ET.fromstring(zf.read('ppt/presentation.xml'))
        rels = rels_map(zf, 'ppt/_rels/presentation.xml.rels')
        out = []
        for el in pres.iter(p('sldId')):
            rid = el.get('{%s}id' % R_NS)
            target = rels.get(rid)
            if target:
                path = resolve_target('ppt', target)
                if path in names:
                    out.append((len(out) + 1, path))
        if out:
            return out
    except Exception:
        pass
    slides = sorted([n for n in names if re.match(r'^ppt/slides/slide\\d+\\.xml$', n)],
                    key=lambda n: int(re.search(r'slide(\\d+)', n).group(1)))
    return [(i + 1, n) for i, n in enumerate(slides)]


def notes_part_for_slide(zf, slide_path):
    names = set(zf.namelist())
    base = posixpath.dirname(slide_path)
    stem = posixpath.basename(slide_path)
    rels_path = posixpath.join(base, '_rels', stem + '.rels')
    rels = rels_map(zf, rels_path)
    for rid, target in rels.items():
        path = resolve_target(base, target)
        if '/notesSlide' in path and path in names:
            return path
    # fallback: find a notes slide whose own relationships point back to this slide
    for n in names:
        if not re.match(r'^ppt/notesSlides/notesSlide\\d+\\.xml$', n):
            continue
        back = rels_map(zf, 'ppt/notesSlides/_rels/%s.rels' % posixpath.basename(n))
        for rid, target in back.items():
            if resolve_target('ppt/notesSlides', target) == slide_path:
                return n
    return None


def paragraphs_of(element):
    out = []
    for para in element.iter(a('p')):
        parts = []
        for node in para.iter():
            if node.tag == a('t'):
                parts.append(node.text or '')
            elif node.tag == a('br'):
                parts.append('\\n')
        text = ''.join(parts).strip()
        if text:
            out.append(text)
    return out


def slide_content(xml_bytes):
    root = ET.fromstring(xml_bytes)
    sp_tree = root.find('.//' + p('spTree'))
    items = []
    if sp_tree is None:
        return items
    for child in list(sp_tree):
        if child.tag == p('sp'):
            ph = child.find('.//' + p('ph'))
            ph_type = ph.get('type') if ph is not None else None
            texts = paragraphs_of(child.find(p('txBody')) if child.find(p('txBody')) is not None else child)
            if texts:
                items.append({'kind': 'text', 'placeholder': ph_type, 'lines': texts})
        elif child.tag == p('graphicFrame'):
            tbl = child.find('.//' + a('tbl'))
            if tbl is not None:
                rows = []
                for tr in tbl.findall(a('tr')):
                    cells = []
                    for tc in tr.findall(a('tc')):
                        tx = tc.find(a('txBody'))
                        cells.append(' '.join(paragraphs_of(tx)) if tx is not None else '')
                    rows.append(cells)
                if rows:
                    items.append({'kind': 'table', 'rows': rows})
    return items


def notes_content(xml_bytes):
    root = ET.fromstring(xml_bytes)
    for sp in root.iter(p('sp')):
        ph = sp.find('.//' + p('ph'))
        tx = sp.find(p('txBody'))
        if ph is not None and ph.get('type') == 'body' and tx is not None:
            return paragraphs_of(tx)
    # fallback: all text except slide number/image placeholders
    out = []
    for sp in root.iter(p('sp')):
        ph = sp.find('.//' + p('ph'))
        if ph is not None and ph.get('type') in ('sldNum', 'sldImg', 'hdr', 'ftr', 'dt'):
            continue
        tx = sp.find(p('txBody'))
        if tx is not None:
            out.extend(paragraphs_of(tx))
    return out


def read_theme(zf):
    try:
        root = ET.fromstring(zf.read('ppt/theme/theme1.xml'))
        scheme = root.find('.//' + a('clrScheme'))
        colors = {}
        if scheme is not None:
            for ch in list(scheme):
                name = ch.tag.split('}')[-1]
                srgb = ch.find(a('srgbClr'))
                sysclr = ch.find(a('sysClr'))
                if srgb is not None:
                    colors[name] = '#' + (srgb.get('val') or '')
                elif sysclr is not None:
                    colors[name] = '#' + (sysclr.get('lastClr') or '')
        fonts = {}
        for key, tag in (('major', 'majorFont'), ('minor', 'minorFont')):
            el = root.find('.//' + a(tag))
            if el is not None:
                latin = el.find(a('latin'))
                if latin is not None:
                    fonts[key] = latin.get('typeface') or ''
        return {'colors': colors, 'fonts': fonts}
    except Exception:
        return {'colors': {}, 'fonts': {}}


def cmd_read(args):
    with zipfile.ZipFile(args.file, 'r') as zf:
        names = set(zf.namelist())
        if 'ppt/presentation.xml' not in names:
            print('error: not a PowerPoint file (ppt/presentation.xml missing)', file=sys.stderr)
            return 1
        order = slide_order(zf)
        slides_out = []
        for no, path in order:
            items = slide_content(zf.read(path))
            notes_path = notes_part_for_slide(zf, path)
            notes = notes_content(zf.read(notes_path)) if notes_path else []
            slides_out.append({'number': no, 'part': path, 'items': items, 'notes': notes})
        theme = read_theme(zf)
        core = {}
        if 'docProps/core.xml' in names:
            try:
                cp = ET.fromstring(zf.read('docProps/core.xml'))
                for el in cp:
                    tag = el.tag.split('}')[-1]
                    if tag in ('title', 'creator') and (el.text or '').strip():
                        core[tag] = el.text.strip()
            except Exception:
                pass
    if args.json:
        print(json.dumps({'core': core, 'theme': theme, 'slides': slides_out}, indent=2, ensure_ascii=False))
        return 0
    lines = []
    if core.get('title'):
        lines.append('Deck: ' + core['title'])
    if core.get('creator'):
        lines.append('Author: ' + core['creator'])
    if theme.get('colors'):
        c = theme['colors']
        lines.append('Theme: bg=%s fg=%s accent=%s fonts=%s/%s' % (
            c.get('lt1', '?'), c.get('dk1', '?'), c.get('accent1', '?'),
            theme.get('fonts', {}).get('major', '?'), theme.get('fonts', {}).get('minor', '?')))
    if lines:
        lines.append('')
    for s in slides_out:
        lines.append('--- Slide %d ---' % s['number'])
        for it in s['items']:
            if it['kind'] == 'table':
                for row in it['rows']:
                    lines.append('\\t'.join(row))
            else:
                lines.extend(it['lines'])
        if s['notes']:
            lines.append('[Speaker notes]')
            lines.extend(s['notes'])
        lines.append('')
    print('\\n'.join(lines).rstrip())
    return 0


# ---------------------------------------------------------------- editing

def rewrite_zip(src, replacements, out):
    parent = os.path.dirname(os.path.abspath(out))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = out + '.tmp'
    with zipfile.ZipFile(src, 'r') as zin, zipfile.ZipFile(tmp, 'w') as zout:
        existing = set()
        for info in zin.infolist():
            existing.add(info.filename)
            data = replacements.get(info.filename)
            if data is None:
                data = zin.read(info.filename)
            zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
            zi.compress_type = info.compress_type if info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) else zipfile.ZIP_DEFLATED
            zi.external_attr = info.external_attr
            zi.internal_attr = info.internal_attr
            zout.writestr(zi, data)
        for name, data in replacements.items():
            if name not in existing:
                zout.writestr(name, data)
    os.replace(tmp, out)


def xml_bytes(root):
    return (XML_DECL + ET.tostring(root, encoding='utf-8').decode('utf-8')).encode('utf-8')


def cmd_replace(args):
    if args.find == '':
        print('error: --find must not be empty', file=sys.stderr)
        return 1
    out = args.out or args.file
    total = 0
    replacements = {}
    with zipfile.ZipFile(args.file, 'r') as zf:
        for n in zf.namelist():
            if not re.match(r'^ppt/(slides/slide|notesSlides/notesSlide)\\d+\\.xml$', n):
                continue
            try:
                root = ET.fromstring(zf.read(n))
            except Exception:
                continue
            changed = False
            for para in root.iter(a('p')):
                ts = list(para.iter(a('t')))
                if not ts:
                    continue
                joined = ''.join(t.text or '' for t in ts)
                if args.find not in joined:
                    continue
                if args.first and total >= 1:
                    continue
                new_text = joined.replace(args.find, args.replace, 1) if args.first else joined.replace(args.find, args.replace)
                ts[0].text = new_text
                for t in ts[1:]:
                    t.text = ''
                total += 1 if args.first else joined.count(args.find)
                changed = True
            if changed:
                replacements[n] = xml_bytes(root)
    if not total:
        print('No occurrences of %r found; file not changed.' % args.find)
        return 0
    rewrite_zip(args.file, replacements, out)
    print('Replaced %d occurrence(s); wrote %s' % (total, out))
    return 0


def set_notes_on_xml(xml_bytes_in, text):
    root = ET.fromstring(xml_bytes_in)
    body = None
    for sp in root.iter(p('sp')):
        ph = sp.find('.//' + p('ph'))
        if ph is not None and ph.get('type') == 'body':
            body = sp.find(p('txBody'))
            if body is not None:
                break
    if body is None:
        return None
    for old in list(body.findall(a('p'))):
        body.remove(old)
    lines = str(text).replace('\\r\\n', '\\n').split('\\n')
    for ln in lines:
        para = ET.SubElement(body, a('p'))
        if ln.strip() == '':
            end = ET.SubElement(para, a('endParaRPr'))
            end.set('lang', 'en-US')
            end.set('sz', '1200')
            continue
        run = ET.SubElement(para, a('r'))
        rpr = ET.SubElement(run, a('rPr'))
        rpr.set('lang', 'en-US')
        rpr.set('dirty', '0')
        t = ET.SubElement(run, a('t'))
        t.text = ln
    return xml_bytes(root)


def next_rel_id(rels_text):
    ids = [int(x) for x in re.findall(r'Id="rId(\\d+)"', rels_text)]
    return 'rId%d' % ((max(ids) if ids else 0) + 1)


def cmd_notes(args):
    if not args.set:
        print('error: provide at least one --set N=TEXT', file=sys.stderr)
        return 1
    assignments = []
    for item in args.set:
        if '=' not in item:
            print('error: --set expects N=TEXT, got %r' % item, file=sys.stderr)
            return 1
        num, text = item.split('=', 1)
        try:
            n = int(num)
        except ValueError:
            print('error: slide number must be an integer, got %r' % num, file=sys.stderr)
            return 1
        assignments.append((n, text))
    if args.text_file:
        assignments = [(n, open(args.text_file, 'r', encoding='utf-8').read()) for n, _ in assignments]
    out = args.out or args.file
    replacements = {}
    messages = []
    with zipfile.ZipFile(args.file, 'r') as zf:
        names = set(zf.namelist())
        order = slide_order(zf)
        by_no = dict(order)
        for n, text in assignments:
            if n not in by_no:
                print('error: slide %d does not exist (deck has %d slides)' % (n, len(order)), file=sys.stderr)
                return 1
            slide_path = by_no[n]
            notes_path = notes_part_for_slide(zf, slide_path)
            if notes_path:
                xml_in = replacements.get(notes_path) or zf.read(notes_path)
                updated = set_notes_on_xml(xml_in, text)
                if updated is None:
                    print('error: slide %d notes part has no body placeholder (%s)' % (n, notes_path), file=sys.stderr)
                    return 1
                replacements[notes_path] = updated
                messages.append('slide %d: updated %s' % (n, notes_path))
                continue
            # create a new notes slide if a notes master already exists
            if 'ppt/notesMasters/notesMaster1.xml' not in names:
                print('error: slide %d has no notes and the deck has no notes master. Re-create the deck with "create --spec" including notes, or add notes in PowerPoint.' % n, file=sys.stderr)
                return 1
            existing = [int(m.group(1)) for m in (re.match(r'^ppt/notesSlides/notesSlide(\\d+)\\.xml$', x) for x in names) if m]
            k = (max(existing) if existing else 0) + 1
            new_path = 'ppt/notesSlides/notesSlide%d.xml' % k
            replacements[new_path] = build_notes_slide_xml(text).encode('utf-8')
            replacements['ppt/notesSlides/_rels/notesSlide%d.xml.rels' % k] = rels_xml([
                ('rId1', REL_BASE + '/notesMaster', '../notesMasters/notesMaster1.xml'),
                ('rId2', REL_BASE + '/slide', '../slides/slide%d.xml' % n),
            ]).encode('utf-8')
            # relationship from slide -> notes slide
            base = posixpath.dirname(slide_path)
            stem = posixpath.basename(slide_path)
            rels_path = posixpath.join(base, '_rels', stem + '.rels')
            rels_text = zf.read(rels_path).decode('utf-8') if rels_path in names else (XML_DECL + '<Relationships xmlns="%s"></Relationships>' % PKG_REL_NS)
            rid = next_rel_id(rels_text)
            rels_text = rels_text.replace('</Relationships>',
                                          '<Relationship Id="%s" Type="%s/notesSlide" Target="../notesSlides/notesSlide%d.xml"/></Relationships>' % (rid, REL_BASE, k))
            replacements[rels_path] = rels_text.encode('utf-8')
            # content type override
            ct_path = '[Content_Types].xml'
            ct_text = replacements.get(ct_path, zf.read(ct_path)).decode('utf-8')
            if '/ppt/notesSlides/notesSlide%d.xml' % k not in ct_text:
                ct_text = ct_text.replace('</Types>', '<Override PartName="/ppt/notesSlides/notesSlide%d.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>' % k)
            replacements[ct_path] = ct_text.encode('utf-8')
            messages.append('slide %d: created %s' % (n, new_path))
        new_names = names | set(replacements.keys())
    rewrite_zip(args.file, replacements, out)
    for m in messages:
        print(m)
    print('Wrote ' + out)
    return 0


# ---------------------------------------------------------------- validation

def validate_file(path):
    errors = []
    warnings = []
    try:
        zf = zipfile.ZipFile(path, 'r')
    except Exception as e:
        return ['Not a readable ZIP archive: %s' % e], []
    with zf:
        bad = zf.testzip()
        if bad:
            errors.append('Corrupt ZIP member: ' + bad)
        names = set(zf.namelist())
        for req in ('[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/theme/theme1.xml'):
            if req not in names:
                errors.append('Missing required part: ' + req)
        parsed = {}
        for n in sorted(names):
            if n.endswith('.xml') or n.endswith('.rels'):
                try:
                    parsed[n] = ET.fromstring(zf.read(n))
                except Exception as e:
                    errors.append('Malformed XML in %s: %s' % (n, e))
        for n, root in parsed.items():
            if not n.endswith('.rels'):
                continue
            base = posixpath.dirname(posixpath.dirname(n))
            for rel in root:
                if not rel.tag.endswith('Relationship'):
                    continue
                if (rel.get('TargetMode') or '').lower() == 'external':
                    continue
                target = (rel.get('Target') or '').split('#')[0]
                if not target:
                    continue
                resolved = resolve_target(base, target)
                if resolved not in names:
                    errors.append('Relationship %s in %s points to a missing part: %s' % (rel.get('Id'), n, resolved))
        ct = parsed.get('[Content_Types].xml')
        if ct is not None:
            defaults = set()
            overrides = set()
            for el in ct:
                tag = el.tag.split('}')[-1]
                if tag == 'Default':
                    defaults.add((el.get('Extension') or '').lower())
                elif tag == 'Override':
                    pn = (el.get('PartName') or '').lstrip('/')
                    overrides.add(pn)
                    if pn not in names:
                        warnings.append('Content-type override for a missing part: /' + pn)
            if 'ppt/presentation.xml' not in overrides:
                errors.append('Missing content-type override for /ppt/presentation.xml')
            for n in names:
                if n.endswith('/'):
                    continue
                base = posixpath.basename(n)
                ext = base.rsplit('.', 1)[-1].lower() if '.' in base else ''
                if n not in overrides and ext not in defaults:
                    warnings.append('No content type declared for part: ' + n)
        order = slide_order(zf)
        if not order:
            errors.append('Deck has no slides')
        for no, sp in order:
            if sp not in parsed:
                errors.append('Slide %d is not well-formed: %s' % (no, sp))
        if 'ppt/presentation.xml' in parsed:
            rels = rels_map(zf, 'ppt/_rels/presentation.xml.rels')
            pres = parsed['ppt/presentation.xml']
            ids = [el.get('{%s}id' % R_NS) for el in pres.iter(p('sldId'))]
            if not ids:
                errors.append('presentation.xml sldIdLst has no slides')
            for rid in ids:
                if rid not in rels:
                    errors.append('presentation.xml references unknown relationship ' + str(rid))
    return errors, warnings


def cmd_validate(args):
    errors, warnings = validate_file(args.file)
    for w in warnings:
        print('warning: ' + w)
    if errors:
        for e in errors:
            print('error: ' + e, file=sys.stderr)
        print('INVALID: %d error(s), %d warning(s)' % (len(errors), len(warnings)))
        return 1
    print('OK: %s is a valid .pptx package (%d warning(s))' % (args.file, len(warnings)))
    return 0


def cmd_create(args):
    spec = json.loads(sys.stdin.read() if args.spec == '-' else open(args.spec, 'r', encoding='utf-8').read())
    if args.title is not None:
        spec['title'] = args.title
    if args.author is not None:
        spec['author'] = args.author
    write_pptx(args.output, spec)
    print('Wrote %s (%d slide(s))' % (args.output, len(spec.get('slides') or [])))
    return 0


def build_parser():
    p = argparse.ArgumentParser(prog='pptx.py', description='Create, read, edit and validate PowerPoint .pptx decks (Python stdlib only).')
    sub = p.add_subparsers(dest='cmd')

    r = sub.add_parser('read', help='print slide text, tables and speaker notes')
    r.add_argument('file')
    r.add_argument('--json', action='store_true', help='emit structured JSON')
    r.set_defaults(func=cmd_read)

    c = sub.add_parser('create', help='create a .pptx from a JSON deck spec')
    c.add_argument('output')
    c.add_argument('--spec', required=True, help='JSON spec file, or - for stdin')
    c.add_argument('--title')
    c.add_argument('--author')
    c.set_defaults(func=cmd_create)

    rp = sub.add_parser('replace', help='find/replace text in slides and notes')
    rp.add_argument('file')
    rp.add_argument('--find', required=True)
    rp.add_argument('--replace', default='')
    rp.add_argument('--out', help='output path (default: edit in place)')
    rp.add_argument('--first', action='store_true')
    rp.set_defaults(func=cmd_replace)

    n = sub.add_parser('notes', help='set speaker notes: --set 2="notes text" (repeatable)')
    n.add_argument('file')
    n.add_argument('--set', action='append', metavar='N=TEXT')
    n.add_argument('--text-file', action='store_true', help='treat each TEXT as a UTF-8 file path to read')
    n.add_argument('--out', help='output path (default: edit in place)')
    n.set_defaults(func=cmd_notes)

    v = sub.add_parser('validate', help='check ZIP structure, XML, relationships, content types and slides')
    v.add_argument('file')
    v.set_defaults(func=cmd_validate)
    return p


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, 'func', None):
        parser.print_help()
        return 1
    try:
        return args.func(args)
    except BrokenPipeError:
        return 0
    except (zipfile.BadZipFile, KeyError, ET.ParseError, ValueError, OSError) as e:
        print('error: %s' % e, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
`
      },
      {
        path: "reference/pptx-ooxml.md",
        content: `# PPTX package reference (PresentationML)

A .pptx deck is an OOXML ZIP package. Slides are self-contained drawings that inherit colors and fonts from a theme through a slide master and slide layouts. Speaker notes are separate parts linked from each slide.

## Package map

\`\`\`
[Content_Types].xml               Defaults (rels, xml) + Override for every slide, layout, master, theme, notes part
_rels/.rels                       officeDocument → ppt/presentation.xml, core-properties, extended-properties
docProps/core.xml                 title, creator, modified timestamps
docProps/app.xml                  application name, slide count
ppt/presentation.xml              sldMasterIdLst, sldIdLst, notesMasterIdLst, sldSz (cx/cy), notesSz, defaultTextStyle
ppt/_rels/presentation.xml.rels   relationships to slideMaster, theme, each slide, notesMaster, presProps, viewProps, tableStyles
ppt/theme/theme1.xml              clrScheme, fontScheme, fmtScheme
ppt/slideMasters/slideMaster1.xml master spTree + clrMap + sldLayoutIdLst + txStyles
ppt/slideMasters/_rels/...        slideLayout1, slideLayout2, theme
ppt/slideLayouts/slideLayout1.xml Title Slide layout (type="title")
ppt/slideLayouts/slideLayout2.xml Title and Content layout (type="obj")
ppt/slides/slideN.xml             one per slide (N = 1..count)
ppt/slides/_rels/slideN.xml.rels  slideLayout (required) + optional notesSlide
ppt/notesMasters/notesMaster1.xml notes master with sldImg + body placeholders (only when notes exist)
ppt/notesSlides/notesSlideK.xml   speaker notes (K counts notes slides, not slides)
ppt/notesSlides/_rels/...         notesMaster + back link to its slide
ppt/presProps.xml, viewProps.xml, tableStyles.xml
\`\`\`

Notes slide numbering is independent of slide numbering: always resolve a slide's notes through the slide's .rels (relationship type \`.../notesSlide\`), never by assuming \`notesSlide3.xml\` belongs to slide 3.

## Units and geometry

- 1 inch = 914400 EMU; 1 point = 12700 EMU. 16:9 widescreen slide: \`cx="12192000" cy="6858000"\`; 4:3 is \`9144000 × 6858000\`.
- Font sizes in DrawingML (\`sz\`) are hundredths of a point: 20 pt = \`sz="2000"\`.
- Text box: \`<p:sp><p:nvSpPr>…<p:nvPr>…</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x y/><a:ext cx cy/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p>…</a:p></p:txBody></p:sp>\`
- Paragraph: \`<a:p><a:pPr algn="l" marL="342900" indent="-285750"><a:spcBef/><a:spcAft/><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr …/></a:pPr><a:r><a:rPr lang="en-US" sz="2000" b="1"><a:solidFill><a:srgbClr val="111827"/></a:solidFill></a:rPr><a:t>Text</a:t></a:r></a:p>\`
- Placeholders: \`<p:ph type="title"/>\`, \`<p:ph type="ctrTitle"/>\`, \`<p:ph type="subTitle" idx="1"/>\`, \`<p:ph type="body" idx="1"/>\`. A slide placeholder should use the same type/idx as the layout placeholder it inherits from.
- Tables use \`<p:graphicFrame>\` with \`<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">\` and an \`<a:tbl>\`: \`tblPr\` (firstRow/bandRow + tableStyleId), \`tblGrid\` (one \`gridCol w\` per column), \`a:tr\` (with \`h\`) containing \`a:tc\` cells. Each cell needs \`<a:txBody><a:bodyPr/><a:lstStyle/><a:p>…</a:p></a:txBody>\` and \`<a:tcPr>\` (borders + fill). A \`graphicFrame\` uses \`<p:xfrm>\` (not \`spPr\`) for its position.
- Slide background: \`<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>\` inside \`p:cSld\` before \`p:spTree\`.

## Theme (ppt/theme/theme1.xml)

- \`<a:clrScheme>\` children in order: \`dk1\`, \`lt1\`, \`dk2\`, \`lt2\`, \`accent1\`…\`accent6\`, \`hlink\`, \`folHlink\`. Values are \`<a:srgbClr val="RRGGBB"/>\` or \`<a:sysClr val="windowText" lastClr="000000"/>\`.
- \`<a:fontScheme>\` has \`majorFont\` (headings, referenced as \`+mj-lt\`) and \`minorFont\` (body, \`+mn-lt\`); each carries \`<a:latin typeface="…"/>\`.
- \`<a:fmtScheme>\` must include \`fillStyleLst\`, \`lnStyleLst\`, \`effectStyleLst\` and \`bgFillStyleLst\` (at least three entries each; \`schemeClr val="phClr"\` placeholders are fine).
- The slide master's \`<p:clrMap>\` maps \`bg1/tx1/bg2/tx2\` to scheme names: \`bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" … hlink="hlink" folHlink="folHlink"\`.
- Shapes can set explicit \`srgbClr\` fills, which override theme colors; the helper uses the theme colors so editing theme1.xml restyles the deck.

## Speaker notes

Each notes slide is a \`p:notes\` part with two shapes: the slide-image placeholder (\`<p:ph type="sldImg"/>\`, no text) and the notes body placeholder (\`<p:ph type="body" idx="1"/>\`). Link it from \`ppt/slides/_rels/slideN.xml.rels\` with type \`.../notesSlide\` and target \`../notesSlides/notesSlideK.xml\`; its own rels point to \`../notesMasters/notesMaster1.xml\` and back to \`../slides/slideN.xml\`. Add content-type Overrides for each notesSlide and the notesMaster. The presentation part references the notes master via \`<p:notesMasterIdLst><p:notesMasterId r:id="…"/></p:notesMasterIdLst>\`.

## Editing recipe

1. Unzip to a scratch directory: \`unzip -q deck.pptx -d work\`.
2. Change text inside \`<a:t>\` elements; keep each paragraph's runs and run properties intact where possible. For find/replace across split runs, join the runs' text, write the result into the first \`<a:t>\` and empty the rest (as \`pptx.py replace\` does).
3. Add new slides by copying an existing slide part, giving it a new filename, adding a \`<p:sldId>\` and presentation relationship, a slide .rels (layout + optional notes), and a content-type Override. Never reuse relationship ids within one .rels file.
4. Repack from inside \`work\` so ZIP paths are relative (\`cd work && zip -q -r -X ../out.pptx '[Content_Types].xml' _rels docProps ppt\`).
5. Run \`python3 scripts/pptx.py validate out.pptx\` and \`read out.pptx\`; on macOS, \`qlmanage -t -s 800 -o preview out.pptx\` renders a thumbnail for a visual sanity check.

## Validation checklist

- ZIP opens; required parts exist (\`[Content_Types].xml\`, \`_rels/.rels\`, \`ppt/presentation.xml\`, master, theme).
- Every .xml/.rels part parses; every internal relationship target exists; every slide has a layout relationship.
- \`presentation.xml\` \`sldIdLst\` ids resolve through \`presentation.xml.rels\` and match the slide files present.
- Every slide, layout, master, theme, notesMaster and notesSlide has a content-type Override.
- \`read\` shows the intended titles, body text, tables and notes; thumbnail render looks sane.
`
      },
    ]
  },
  {
    dir: "spreadsheets",
    name: "spreadsheets",
    description: "Create, read, edit, validate and recalculate Excel (.xlsx) workbooks: multi-sheet data, formulas with cached values or LibreOffice recalc, number formats, CSV import. Use for spreadsheets, workbooks and .xlsx deliverables.",
    version: SEED_VERSION,
    body: `# Spreadsheets (.xlsx)

Use this skill when the user wants an Excel workbook, a spreadsheet, a data table with formulas, or a .xlsx deliverable created, edited, read or cleaned.

## Fast path (bundled helper)

\`scripts/xlsx.py\` uses only the Python 3 standard library (Python 3.7+, \`/usr/bin/python3\` on macOS). Run it from this skill folder.

- Create from a JSON spec: \`python3 scripts/xlsx.py create book.xlsx --spec book.json\`
- Create from CSV/TSV: \`python3 scripts/xlsx.py create book.xlsx --csv "Sales=sales.csv" --header\` (repeat \`--csv\` for several sheets; delimiter is auto-detected or pass \`--delimiter\`)
- Read: \`python3 scripts/xlsx.py read book.xlsx\` prints each sheet as TSV with formulas and cached values; add \`--json\` for structured cells
- Replace text: \`python3 scripts/xlsx.py replace book.xlsx --find "old" --replace "new" [--out book2.xlsx]\`
- Validate: \`python3 scripts/xlsx.py validate book.xlsx\`
- Recalculate with LibreOffice when available: \`python3 scripts/xlsx.py recalc book.xlsx\` (otherwise it prints a clear skip message and you rely on cached values or Excel's fullCalcOnLoad)

If \`openpyxl\` is installed you may prefer it for complex styling or charts, but it is not required; the stdlib helper handles the common authoring tasks and its output is validated by the same rules.

## Workbook spec format

\`\`\`json
{
  "title": "Budget 2026",
  "author": "Finance",
  "sheets": [
    {
      "name": "Summary",
      "columns": [
        { "header": "Month", "width": 14 },
        { "header": "Revenue", "format": "#,##0.00", "width": 14 },
        { "header": "Cost", "format": "#,##0.00", "width": 14 },
        { "header": "Margin", "format": "0.0%", "width": 10 }
      ],
      "rows": [
        ["Jan", 12000.5, 8000, "=(B2-C2)/B2"],
        ["Feb", 15000, 9000, "=(B3-C3)/B3"],
        { "A": "Total", "B": { "formula": "SUM(B2:B3)", "value": 27000.5 }, "C": { "formula": "SUM(C2:C3)" }, "D": { "style": "bold", "formula": "B4*0.1", "value": 48.6 } }
      ],
      "freeze": "A2"
    }
  ]
}
\`\`\`

- \`columns\` generates the header row (styled) and column widths; rows can be arrays positioned from column A, or objects keyed by header name or column letter (header names are matched first, so a header called \`Qty\` is not mistaken for a column).
- Cell values: numbers stay numeric, strings become inline strings, booleans stay boolean. A string starting with \`=\` becomes a formula. An object cell accepts \`f\`/\`formula\`, \`v\`/\`value\`/\`cached\`, \`style\` (\`normal\`, \`bold\`, \`header\`, \`muted\`, \`wrap\`), \`format\`/\`numFormat\` (e.g. \`#,##0.00\`, \`0.0%\`, \`yyyy-mm-dd\`) and \`bold\`.
- Multiple sheets: add one entry per sheet with unique names (the helper sanitises illegal characters and de-duplicates names). Keep raw data on one sheet and calculations/summary on another; reference across sheets with \`'Raw Data'!B2\`.
- CSV import: \`--csv "Sales=sales.csv"\` creates a sheet named Sales. Numbers are coerced; values with leading zeros stay text. Always spot-check delimiter, headers and date columns after import.

## Formulas and recalculation

OOXML does not compute formulas. Decide up front how numbers stay correct:

1. **Human opens it in Excel/Numbers:** \`fullCalcOnLoad="1"\` (always written) triggers recalculation. Fine for delivered workbooks, but previewers and text readers may show formulas without values.
2. **Provide cached results:** use \`{"f": "SUM(B2:B3)", "v": 27000.5}\`. Compute carefully (or verify with a quick Python calculation) so the cache matches the formula. \`xlsx.py read\` prints \`=FORMULA [cached]\` so you can confirm what is stored.
3. **Recalculate with LibreOffice:** run \`xlsx.py recalc\` if \`soffice\` exists; it rewrites the file with computed cached values. If it reports that LibreOffice is missing, say so and fall back to option 2 or 1.

Common mistakes: forgetting that references shift when you insert rows; mixing text and numbers ("1,200" as text will not sum); dividing by zero in margins (\`IFERROR((B2-C2)/B2, 0)\`); percentages stored as 12 instead of 0.12; dates stored as text. State assumptions in your final summary.

## Reading and review

- \`read\` prints one block per sheet (\`--- Sheet: Name ---\`) with tab-separated rows, gaps preserved, formulas shown as \`=FORMULA\` plus \`[cached]\` when present.
- \`--json\` returns cells keyed by reference with \`value\`, \`type\`, \`formula\` and \`cached\`, useful for checking totals or extracting tables.
- Shared formulas (followers with no text) display the master formula text; the cached value still reflects the shifted formula for that cell.
- When summarising a workbook for the user, mention sheet count, sheet names, row counts, the formulas used and any cells lacking cached values.

## Quality checklist

- [ ] \`validate\` exits 0: ZIP, XML, relationships, sheet names, cell refs and style indexes are valid.
- [ ] \`read\` shows the intended sheet names, headers, rows and formulas; totals include cached values or are recalculated.
- [ ] Header row styled, columns wide enough, number formats applied (currency/percent/decimals) instead of raw floats.
- [ ] No stray empty rows/columns at the top or left; freeze panes on sheets longer than a screen.
- [ ] All formulas reference the correct ranges; check \`#REF!\`/\`#DIV/0!\` possibilities and guard divisions with \`IFERROR\`.
- [ ] Report the absolute output path, sheet names and a short summary.

## Common failure modes

- Excel repairs the file: usually a missing relationship or content-type Override, bad sheet name, style index beyond \`cellXfs\`, or malformed XML. Run \`validate\` and fix the reported part.
- Numbers stored as text: CSV/string values that look numeric but carry spaces or leading zeros. Clean them before writing or use numeric JSON values.
- Formula shows 0 or blank in a preview: no cached value. Use \`{"f": ..., "v": ...}\` or \`recalc\`.
- \`replace\` changed more cells than expected: shared strings are shared by every cell that uses them. For a single cell, edit the sheet XML inline string directly.
- Sheet name rejected or renamed with a suffix: duplicates and illegal characters are sanitised; choose a unique name under 31 characters.
`,
    files: [
      {
        path: "scripts/xlsx.py",
        executable: true,
        content: `#!/usr/bin/env python3
"""xlsx.py - create, read, edit, validate and (optionally) recalculate Excel (.xlsx) workbooks with only the Python standard library.

Subcommands: read, create, replace, validate, recalc.
Run with -h on any subcommand for options.
"""
import argparse
import csv
import datetime
import json
import math
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as _xml_escape

MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
EP_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties'
CP_NS = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties'
DC_NS = 'http://purl.org/dc/elements/1.1/'
DCTERMS_NS = 'http://purl.org/dc/terms/'
XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance'
XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n'
REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
HEADER_FILL = '1F4E78'

BUILTIN_NUM_FMTS = {
    'General': 0, '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10, '0.00E+00': 11,
    'mm-dd-yy': 14, 'd-mmm-yy': 15, 'd-mmm': 16, 'mmm-yy': 17, 'h:mm AM/PM': 18, 'h:mm:ss AM/PM': 19,
    'h:mm': 20, 'h:mm:ss': 21, 'm/d/yy h:mm': 22, '@': 49,
}
STYLE_ALIASES = {
    'normal': None, '': None, 'default': None, 'bold': None, 'strong': None, 'header': None, 'muted': None,
    'dim': None, 'wrap': None, 'text': None,
}


def esc(s):
    return _xml_escape(str(s))


def attr(s):
    return _xml_escape(str(s), {'"': '&quot;'})


def m(tag):
    return '{%s}%s' % (MAIN_NS, tag)


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def col_letter(n):
    """1 -> A, 27 -> AA."""
    out = ''
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def col_index(letters):
    n = 0
    for ch in letters.upper():
        n = n * 26 + (ord(ch) - 64)
    return n


def split_ref(ref):
    mt = re.match(r'^([A-Za-z]+)(\\d+)$', str(ref).strip())
    if not mt:
        return None
    return col_index(mt.group(1)), int(mt.group(2))


# ---------------------------------------------------------------- styles

class Styles:
    def __init__(self):
        self.custom_num_fmts = []
        self.num_fmt_ids = dict(BUILTIN_NUM_FMTS)
        self.xfs = [
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
            '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
            '<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
            '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>',
        ]
        self.cache = {}

    def base_style(self, name):
        key = (name or 'normal').strip().lower()
        mapping = {'normal': 0, 'default': 0, '': 0, 'bold': 1, 'strong': 1, 'header': 2, 'muted': 3, 'dim': 3, 'wrap': 4}
        if key in mapping:
            return mapping[key]
        return None

    def num_fmt_id(self, code):
        code = str(code)
        if code in self.num_fmt_ids:
            return self.num_fmt_ids[code]
        for i, c in self.custom_num_fmts:
            if c == code:
                return i
        nid = 164 + len(self.custom_num_fmts)
        self.custom_num_fmts.append((nid, code))
        self.num_fmt_ids[code] = nid
        return nid

    def xf(self, style=None, num_format=None, bold=False):
        base = self.base_style(style)
        if base is None:
            raise ValueError('Unknown cell style: %r' % (style,))
        if num_format is None or str(num_format) in ('', 'General'):
            return base if not bold or base in (1, 2) else self.xf(style='bold')
        nid = self.num_fmt_id(num_format)
        is_bold = bool(bold) or base in (1, 2)
        key = ('xf', nid, is_bold)
        if key in self.cache:
            return self.cache[key]
        idx = len(self.xfs)
        font = 1 if is_bold else 0
        self.xfs.append('<xf numFmtId="%d" fontId="%d" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"%s/>' % (nid, font, ' applyFont="1"' if is_bold else ''))
        self.cache[key] = idx
        return idx

    def xml(self):
        num_fmts = ''
        if self.custom_num_fmts:
            num_fmts = '<numFmts count="%d">%s</numFmts>' % (
                len(self.custom_num_fmts), ''.join('<numFmt numFmtId="%d" formatCode="%s"/>' % (i, attr(c)) for i, c in self.custom_num_fmts))
        return (XML_DECL + '<styleSheet xmlns="%s">' % MAIN_NS + num_fmts +
                '<fonts count="4">'
                '<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'
                '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'
                '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'
                '<font><sz val="10"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'
                '</fonts>'
                '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
                '<fill><patternFill patternType="solid"><fgColor rgb="FF%s"/><bgColor indexed="64"/></patternFill></fill></fills>' % HEADER_FILL +
                '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
                '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
                '<cellXfs count="%d">%s</cellXfs>' % (len(self.xfs), ''.join(self.xfs)) +
                '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
                '<dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>'
                '</styleSheet>')


# ---------------------------------------------------------------- value normalization

def is_formula_string(v):
    return isinstance(v, str) and len(v) > 1 and v.startswith('=')


def normalize_cell(raw, col_def=None):
    col_def = col_def if isinstance(col_def, dict) else ({'header': col_def} if col_def is not None else {})
    style = col_def.get('style')
    num_format = col_def.get('format', col_def.get('numFormat'))
    bold = bool(col_def.get('bold'))
    cached = None
    formula = None
    value = raw
    if isinstance(raw, dict):
        if 'style' in raw:
            style = raw.get('style')
        if 'format' in raw or 'numFormat' in raw:
            num_format = raw.get('format', raw.get('numFormat'))
        if 'bold' in raw:
            bold = bool(raw.get('bold'))
        f = raw.get('f', raw.get('formula'))
        if f is not None:
            formula = str(f).lstrip('=').strip()
            cached = raw.get('cached', raw.get('v', raw.get('value')))
            value = None
        elif 'v' in raw:
            value = raw.get('v')
        elif 'value' in raw:
            value = raw.get('value')
        else:
            value = None
    elif is_formula_string(raw):
        formula = raw.lstrip('=').strip()
        value = None
    return {'value': value, 'formula': formula, 'cached': cached, 'style': style, 'num_format': num_format, 'bold': bold}


def number_text(v):
    if isinstance(v, bool):
        return '1' if v else '0'
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        if not math.isfinite(v):
            raise ValueError('Non-finite number cannot be written to a workbook: %r' % v)
        if v.is_integer() and abs(v) < 1e15:
            return str(int(v))
        return format(v, '.15g')
    return str(v)


def cell_xml(ref, spec, styles):
    """Build one <c> element. Returns '' for empty cells without formatting."""
    style = spec.get('style')
    num_format = spec.get('num_format')
    bold = bool(spec.get('bold'))
    if style is not None and str(style).strip().lower() not in STYLE_ALIASES:
        raise ValueError('Unknown machine style %r (use: normal, bold, header, muted, wrap or a number format)' % (style,))
    s_idx = styles.xf(style, num_format, bold) if (style is not None or num_format is not None or bold) else 0
    s_attr = ' s="%d"' % s_idx if s_idx else ''
    formula = spec.get('formula')
    if formula is not None:
        f_xml = '<f>%s</f>' % esc(formula)
        cached = spec.get('cached')
        if cached is None or cached == '':
            return '<c r="%s"%s>%s</c>' % (ref, s_attr, f_xml)
        if isinstance(cached, bool):
            return '<c r="%s"%s t="b">%s<v>%d</v></c>' % (ref, s_attr, f_xml, 1 if cached else 0)
        if isinstance(cached, (int, float)):
            return '<c r="%s"%s>%s<v>%s</v></c>' % (ref, s_attr, f_xml, number_text(cached))
        return '<c r="%s"%s t="str">%s<v>%s</v></c>' % (ref, s_attr, f_xml, esc(cached))
    v = spec.get('value')
    if v is None or v == '':
        return '<c r="%s"%s/>' % (ref, s_attr) if s_attr else ''
    if isinstance(v, bool):
        return '<c r="%s"%s t="b"><v>%d</v></c>' % (ref, s_attr, 1 if v else 0)
    if isinstance(v, (datetime.datetime, datetime.date)):
        epoch = datetime.date(1899, 12, 30)
        d = v.date() if isinstance(v, datetime.datetime) else v
        serial = (d - epoch).days
        if isinstance(v, datetime.datetime):
            serial += (v.hour * 3600 + v.minute * 60 + v.second) / 86400.0
        fmt = num_format or 'yyyy-mm-dd'
        s_idx = styles.xf(style, fmt, bold)
        return '<c r="%s" s="%d"><v>%s</v></c>' % (ref, s_idx, number_text(serial))
    if isinstance(v, (int, float)):
        return '<c r="%s"%s><v>%s</v></c>' % (ref, s_attr, number_text(v))
    text = str(v)
    return '<c r="%s"%s t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>' % (ref, s_attr, esc(text))


# ---------------------------------------------------------------- CSV

def coerce_csv(value):
    if value is None:
        return None
    s = value.strip()
    if s == '':
        return None
    if s.startswith('=') and len(s) > 1:
        return s
    if re.match(r'^[+-]?(0|[1-9]\\d*)$', s) and abs(int(s)) < 10 ** 15:
        return int(s)
    if re.match(r'^[+-]?(0|[1-9]\\d*)\\.\\d+$', s):
        return float(s)
    return value


def read_csv_rows(path, delimiter=None):
    with open(path, 'r', encoding='utf-8-sig', newline='') as fh:
        if delimiter is None:
            sample = fh.read(8192)
            fh.seek(0)
            try:
                delimiter = csv.Sniffer().sniff(sample, delimiters=',;\\t|').delimiter
            except Exception:
                delimiter = ','
        reader = csv.reader(fh, delimiter=delimiter)
        rows = []
        for row in reader:
            rows.append([coerce_csv(c) for c in row])
        while rows and all(c is None for c in rows[-1]):
            rows.pop()
        return rows, delimiter


# ---------------------------------------------------------------- workbook building

def safe_sheet_name(name, used):
    s = re.sub(r"[\\[\\]:*?/\\\\]", ' ', str(name or 'Sheet')).strip().strip("'")
    s = s[:31] or 'Sheet'
    base = s
    i = 2
    while s.lower() in used:
        suffix = ' (%d)' % i
        s = base[:31 - len(suffix)] + suffix
        i += 1
    used.add(s.lower())
    return s


def sheet_from_spec(sheet, styles, base_dir=''):
    name = str(sheet.get('name', 'Sheet'))
    column_defs = []
    for c in sheet.get('columns') or []:
        if isinstance(c, dict):
            column_defs.append(c)
        else:
            column_defs.append({'header': str(c)})
    cells = {}  # (row, col) -> (raw, col_def)
    rows_in = sheet.get('rows')
    header_rows = []
    csv_path = sheet.get('csv')
    if (rows_in is None or rows_in == []) and csv_path:
        p = csv_path if os.path.isabs(csv_path) else os.path.join(base_dir, csv_path)
        csv_rows, _delim = read_csv_rows(p, sheet.get('delimiter'))
        if sheet.get('header', bool(column_defs)):
            if csv_rows:
                header_rows = csv_rows[0]
                csv_rows = csv_rows[1:]
        rows_in = csv_rows
    rows_in = rows_in or []

    def set_cell(r, c, value, col_def=None):
        if value is None or value == '':
            if isinstance(value, dict):
                cells[(r, c)] = (value, col_def)
            return
        cells[(r, c)] = (value, col_def)

    # header row
    r = 1
    if column_defs:
        any_header = any(str(c.get('header', '') or '') != '' for c in column_defs)
        if any_header:
            for i, c in enumerate(column_defs, 1):
                h = c.get('header')
                if h is not None and str(h) != '':
                    set_cell(1, i, str(h), {'style': 'header', 'bold': True})
        else:
            r = 0
    elif header_rows:
        for i, v in enumerate(header_rows, 1):
            if v is not None:
                set_cell(1, i, str(v), {'style': 'header', 'bold': True})
    data_start = 2 if (r == 1 and ((column_defs and any(str(c.get('header', '') or '') != '' for c in column_defs)) or header_rows)) else 1

    header_name_to_col = {}
    if column_defs:
        for i, c in enumerate(column_defs, 1):
            if c.get('header'):
                header_name_to_col[str(c['header'])] = i
    if header_rows:
        for i, v in enumerate(header_rows, 1):
            if v is not None and str(v) not in header_name_to_col:
                header_name_to_col[str(v)] = i

    for ri, row in enumerate(rows_in):
        row_no = data_start + ri
        if isinstance(row, dict):
            for key, value in row.items():
                col = None
                col_def = None
                if isinstance(key, int):
                    col = key
                elif str(key) in header_name_to_col:
                    col = header_name_to_col[str(key)]
                elif re.match(r'^[A-Za-z]{1,3}$', str(key)):
                    col = col_index(str(key))
                elif str(key).isdigit():
                    col = int(key)
                if col is None:
                    raise ValueError('Sheet %r row %d: unknown column key %r' % (name, row_no, key))
                if 1 <= col <= len(column_defs):
                    col_def = column_defs[col - 1]
                set_cell(row_no, col, value, col_def)
        elif isinstance(row, (list, tuple)):
            for ci, value in enumerate(row, 1):
                col_def = column_defs[ci - 1] if ci <= len(column_defs) else None
                set_cell(row_no, ci, value, col_def)
        else:
            set_cell(row_no, 1, row, column_defs[0] if column_defs else None)

    # extend columns if rows are wider than header definitions
    max_col = max([c for (_r, c) in cells.keys()] + [len(column_defs), 1])
    # build rows
    by_row = {}
    for (rr, cc), (raw, col_def) in cells.items():
        by_row.setdefault(rr, []).append((cc, raw, col_def))
    max_row = max(by_row.keys()) if by_row else 1
    row_xml = []
    for rr in sorted(by_row.keys()):
        items = sorted(by_row[rr], key=lambda x: x[0])
        xcells = []
        for cc, raw, col_def in items:
            ref = '%s%d' % (col_letter(cc), rr)
            spec = normalize_cell(raw, col_def)
            xc = cell_xml(ref, spec, styles)
            if xc:
                xcells.append(xc)
        if xcells:
            row_xml.append('<row r="%d" spans="1:%d">%s</row>' % (rr, max_col, ''.join(xcells)))
    dim = 'A1:%s%d' % (col_letter(max_col), max_row) if (cells or max_row > 1 or max_col > 1) else 'A1'
    # freeze panes
    views = '<sheetViews><sheetView workbookViewId="0"/>'
    freeze = sheet.get('freeze')
    if freeze:
        fr = split_ref(freeze)
        if fr:
            c_idx, r_idx = fr
            xsplit, ysplit = c_idx - 1, r_idx - 1
            pane_attrs = []
            if xsplit:
                pane_attrs.append('xSplit="%d"' % xsplit)
            if ysplit:
                pane_attrs.append('ySplit="%d"' % ysplit)
            top_left = '%s%d' % (col_letter(c_idx), r_idx)
            pane_attrs.append('topLeftCell="%s"' % top_left)
            active = 'bottomRight' if (xsplit and ysplit) else ('bottomLeft' if ysplit else 'topRight')
            pane_attrs.append('activePane="%s" state="frozen"' % active)
            views = ('<sheetViews><sheetView workbookViewId="0"><pane %s/><selection pane="%s" activeCell="%s" sqref="%s"/></sheetView></sheetViews>'
                     % (' '.join(pane_attrs), active, top_left, top_left))
        else:
            views = views + '</sheetViews>'
    else:
        views = views + '</sheetViews>'
    cols_xml = ''
    if column_defs:
        col_bits = []
        for i, c in enumerate(column_defs, 1):
            w = c.get('width')
            if w is None:
                h = str(c.get('header', '') or '')
                w = max(10, min(48, len(h) + 4)) if h else 12
            col_bits.append('<col min="%d" max="%d" width="%s" customWidth="1"/>' % (i, i, number_text(float(w))))
        cols_xml = '<cols>%s</cols>' % ''.join(col_bits)
    sheet_xml = (XML_DECL + '<worksheet xmlns="%s"><dimension ref="%s"/>%s<sheetFormatPr defaultRowHeight="15"/>%s<sheetData>%s</sheetData></worksheet>'
                 % (MAIN_NS, dim, views, cols_xml, ''.join(row_xml)))
    return name, sheet_xml


def rels_xml(rels):
    out = [XML_DECL + '<Relationships xmlns="%s">' % PKG_REL_NS]
    for rid, rtype, target in rels:
        out.append('<Relationship Id="%s" Type="%s" Target="%s"/>' % (rid, rtype, attr(target)))
    out.append('</Relationships>')
    return ''.join(out)


def core_xml(title, author):
    stamp = now_iso()
    return (XML_DECL + '<cp:coreProperties xmlns:cp="%s" xmlns:dc="%s" xmlns:dcterms="%s" xmlns:xsi="%s">' % (CP_NS, DC_NS, DCTERMS_NS, XSI_NS) +
            '<dc:title>%s</dc:title><dc:creator>%s</dc:creator><cp:lastModifiedBy>%s</cp:lastModifiedBy>' % (esc(title), esc(author), esc(author)) +
            '<dcterms:created xsi:type="dcterms:W3CDTF">%s</dcterms:created>' % stamp +
            '<dcterms:modified xsi:type="dcterms:W3CDTF">%s</dcterms:modified>' % stamp + '</cp:coreProperties>')


def app_xml(nsheets):
    return XML_DECL + '<Properties xmlns="%s"><Application>Nimbus xlsx.py</Application><Sheets>%d</Sheets></Properties>' % (EP_NS, nsheets)


def write_xlsx(path, spec, base_dir=''):
    sheets = spec.get('sheets')
    if not isinstance(sheets, list) or not sheets:
        raise ValueError('spec must contain a non-empty "sheets" array')
    styles = Styles()
    used_names = set()
    parts = {}
    sheet_entries = []
    overrides = [
        ('/xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'),
        ('/xl/styles.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'),
        ('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'),
        ('/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml'),
    ]
    for i, sh in enumerate(sheets, 1):
        if not isinstance(sh, dict):
            sh = {'name': 'Sheet%d' % i, 'rows': sh}
        name, sxml = sheet_from_spec(sh, styles, base_dir)
        name = safe_sheet_name(name, used_names)
        parts['xl/worksheets/sheet%d.xml' % i] = sxml
        sheet_entries.append((i, name))
        overrides.append(('/xl/worksheets/sheet%d.xml' % i, 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'))
    workbook = (XML_DECL + '<workbook xmlns="%s" xmlns:r="%s">' % (MAIN_NS, R_NS) +
                '<fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="26430"/>'
                '<workbookPr defaultThemeVersion="166925"/>'
                '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>'
                '<sheets>' +
                ''.join('<sheet name="%s" sheetId="%d" r:id="rId%d"/>' % (attr(name), i, i) for i, name in sheet_entries) +
                '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>')
    parts['xl/workbook.xml'] = workbook
    wb_rels = [(('rId%d' % i), REL_BASE + '/worksheet', 'worksheets/sheet%d.xml' % i) for i, _n in sheet_entries]
    wb_rels.append(('rId%d' % (len(sheet_entries) + 1), REL_BASE + '/styles', 'styles.xml'))
    parts['xl/_rels/workbook.xml.rels'] = rels_xml(wb_rels)
    parts['xl/styles.xml'] = styles.xml()
    parts['_rels/.rels'] = rels_xml([
        ('rId1', REL_BASE + '/officeDocument', 'xl/workbook.xml'),
        ('rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'),
        ('rId3', REL_BASE + '/extended-properties', 'docProps/app.xml'),
    ])
    title = str(spec.get('title') or (sheet_entries[0][1] if sheet_entries else 'Workbook'))
    author = str(spec.get('author') or '')
    parts['docProps/core.xml'] = core_xml(title, author)
    parts['docProps/app.xml'] = app_xml(len(sheet_entries))
    ct = (XML_DECL + '<Types xmlns="%s">' % CT_NS +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>' +
          ''.join('<Override PartName="%s" ContentType="%s"/>' % (n, t) for n, t in overrides) + '</Types>')
    parts['[Content_Types].xml'] = ct
    order = ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml', 'xl/workbook.xml',
             'xl/_rels/workbook.xml.rels', 'xl/styles.xml'] + ['xl/worksheets/sheet%d.xml' % i for i, _n in sheet_entries]
    parent = os.path.dirname(os.path.abspath(path))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as z:
        for n in order:
            z.writestr(n, parts[n].encode('utf-8'))
    os.replace(tmp, path)


# ---------------------------------------------------------------- reading

def rels_map(zf, rels_path):
    out = {}
    try:
        root = ET.fromstring(zf.read(rels_path))
    except Exception:
        return out
    for rel in root:
        if rel.tag.endswith('Relationship'):
            out[rel.get('Id')] = rel.get('Target') or ''
    return out


def resolve_target(base_dir, target):
    if target.startswith('/'):
        return target.lstrip('/')
    return posixpath.normpath(posixpath.join(base_dir, target))


def workbook_sheets(zf):
    names = set(zf.namelist())
    rels = rels_map(zf, 'xl/_rels/workbook.xml.rels')
    out = []
    try:
        root = ET.fromstring(zf.read('xl/workbook.xml'))
        for sh in root.iter(m('sheet')):
            name = sh.get('name') or ''
            rid = sh.get('{%s}id' % R_NS)
            target = rels.get(rid) if rid else None
            part = resolve_target('xl', target) if target else None
            if part and part not in names:
                part = None
            out.append({'name': name, 'rid': rid, 'part': part})
    except Exception:
        pass
    if not out or any(s['part'] is None for s in out):
        files = sorted([n for n in names if re.match(r'^xl/worksheets/sheet\\d+\\.xml$', n)],
                       key=lambda n: int(re.search(r'sheet(\\d+)', n).group(1)))
        if not out:
            out = [{'name': 'Sheet%d' % (i + 1), 'rid': None, 'part': f} for i, f in enumerate(files)]
        else:
            unused = [f for f in files if f not in [s['part'] for s in out]]
            for s in out:
                if s['part'] is None and unused:
                    s['part'] = unused.pop(0)
    return [s for s in out if s['part']]


def shared_strings(zf):
    shared = []
    if 'xl/sharedStrings.xml' not in zf.namelist():
        return shared
    try:
        root = ET.fromstring(zf.read('xl/sharedStrings.xml'))
    except Exception:
        return shared
    for si in root.findall(m('si')):
        parts = []
        for node in si.iter():
            if node.tag == m('t'):
                parts.append(node.text or '')
        shared.append(''.join(parts))
    return shared


def parse_sheet_rows(zf, part, shared):
    root = ET.fromstring(zf.read(part))
    row_map = {}
    shared_masters = {}
    for row in root.iter(m('row')):
        cells = {}
        for c in row.findall(m('c')):
            ref = c.get('r')
            t = c.get('t') or ''
            f_el = c.find(m('f'))
            v_el = c.find(m('v'))
            is_el = c.find(m('is'))
            formula = None
            if f_el is not None:
                ftxt = (f_el.text or '').strip()
                if not ftxt and f_el.get('t') == 'shared' and f_el.get('si') is not None:
                    ftxt = shared_masters.get(f_el.get('si'), '')
                elif f_el.get('t') == 'shared' and f_el.get('si') is not None and ftxt:
                    shared_masters[f_el.get('si')] = ftxt
                formula = ftxt
            cached_raw = v_el.text if v_el is not None else None
            if is_el is not None:
                value = ''.join(n.text or '' for n in is_el.iter(m('t')))
                kind = 'str'
            elif v_el is None:
                value = None
                kind = 'empty'
            elif t == 's':
                try:
                    value = shared[int(cached_raw)]
                except Exception:
                    value = cached_raw
                kind = 'str'
            elif t == 'b':
                value = cached_raw == '1'
                kind = 'bool'
            elif t == 'inlineStr':
                value = cached_raw or ''
                kind = 'str'
            elif t in ('str', 'e', 'd'):
                value = cached_raw
                kind = 'str' if t == 'str' else t
            else:
                try:
                    num = float(cached_raw)
                    value = int(num) if num.is_integer() and abs(num) < 1e15 else num
                except Exception:
                    value = cached_raw
                kind = 'number'
            cells[ref or ('%s%d' % (col_letter(len(cells) + 1), row.get('r') or '1'))] = {
                'ref': ref, 'type': kind, 'value': value, 'formula': formula,
                'cached': cached_raw if formula is not None else None,
            }
        if cells:
            row_map[int(row.get('r') or 0)] = cells
    return row_map


def format_cell_plain(cell):
    if cell['formula'] is not None:
        out = '=' + cell['formula']
        if cell['cached'] not in (None, ''):
            out += ' [' + str(cell['cached']) + ']'
        return out
    v = cell['value']
    if v is None:
        return ''
    if isinstance(v, bool):
        return 'TRUE' if v else 'FALSE'
    return str(v)


def cmd_read(args):
    with zipfile.ZipFile(args.file, 'r') as zf:
        if 'xl/workbook.xml' not in zf.namelist():
            print('error: not an Excel workbook (xl/workbook.xml missing)', file=sys.stderr)
            return 1
        shared = shared_strings(zf)
        sheets = workbook_sheets(zf)
        out_sheets = []
        for sh in sheets:
            rows_map = parse_sheet_rows(zf, sh['part'], shared)
            out_sheets.append({'name': sh['name'], 'part': sh['part'], 'rows': rows_map})
    if args.json:
        payload = {'sheets': []}
        for sh in out_sheets:
            rows_out = []
            for r_no in sorted(sh['rows'].keys()):
                cells = sh['rows'][r_no]
                row_out = {}
                for ref, cell in cells.items():
                    row_out[ref] = {k: cell[k] for k in ('value', 'formula', 'cached', 'type') if cell[k] not in (None,)}
                rows_out.append({'row': r_no, 'cells': row_out})
            payload['sheets'].append({'name': sh['name'], 'part': sh['part'], 'rows': rows_out})
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return 0
    lines = []
    for sh in out_sheets:
        lines.append('--- Sheet: %s ---' % sh['name'])
        for r_no in sorted(sh['rows'].keys()):
            cells = sh['rows'][r_no]
            indexed = []
            for ref, cell in cells.items():
                parsed = split_ref(ref) if ref else None
                cidx = parsed[0] if parsed else len(indexed) + 1
                indexed.append((cidx, format_cell_plain(cell)))
            if not indexed:
                continue
            width = max(c for c, _v in indexed)
            row_vals = [''] * width
            for c, v in indexed:
                if 1 <= c <= width:
                    row_vals[c - 1] = v
            if any(v != '' for v in row_vals):
                lines.append('\\t'.join(row_vals))
        lines.append('')
    print('\\n'.join(lines).rstrip())
    return 0


# ---------------------------------------------------------------- editing

def rewrite_zip(src, replacements, out):
    parent = os.path.dirname(os.path.abspath(out))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = out + '.tmp'
    with zipfile.ZipFile(src, 'r') as zin, zipfile.ZipFile(tmp, 'w') as zout:
        for info in zin.infolist():
            data = replacements.get(info.filename)
            if data is None:
                data = zin.read(info.filename)
            zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
            zi.compress_type = info.compress_type if info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) else zipfile.ZIP_DEFLATED
            zi.external_attr = info.external_attr
            zi.internal_attr = info.internal_attr
            zout.writestr(zi, data)
    os.replace(tmp, out)


def xml_bytes(root):
    return (XML_DECL + ET.tostring(root, encoding='utf-8').decode('utf-8')).encode('utf-8')


def cmd_replace(args):
    if args.find == '':
        print('error: --find must not be empty', file=sys.stderr)
        return 1
    out = args.out or args.file
    total = 0
    replacements = {}
    with zipfile.ZipFile(args.file, 'r') as zf:
        for n in zf.namelist():
            if n == 'xl/sharedStrings.xml':
                try:
                    root = ET.fromstring(zf.read(n))
                except Exception:
                    continue
                changed = False
                for si in root.findall(m('si')):
                    ts = list(si.iter(m('t')))
                    if not ts:
                        continue
                    joined = ''.join(t.text or '' for t in ts)
                    if args.find not in joined:
                        continue
                    if args.first and total >= 1:
                        continue
                    new_text = joined.replace(args.find, args.replace, 1) if args.first else joined.replace(args.find, args.replace)
                    ts[0].text = new_text
                    if new_text[:1].isspace() or new_text[-1:].isspace():
                        ts[0].set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
                    for t in ts[1:]:
                        t.text = ''
                    total += 1 if args.first else joined.count(args.find)
                    changed = True
                if changed:
                    replacements[n] = xml_bytes(root)
            elif re.match(r'^xl/worksheets/sheet\\d+\\.xml$', n):
                try:
                    root = ET.fromstring(zf.read(n))
                except Exception:
                    continue
                changed = False
                for is_el in root.iter(m('is')):
                    ts = list(is_el.iter(m('t')))
                    if not ts:
                        continue
                    joined = ''.join(t.text or '' for t in ts)
                    if args.find not in joined:
                        continue
                    if args.first and total >= 1:
                        continue
                    new_text = joined.replace(args.find, args.replace, 1) if args.first else joined.replace(args.find, args.replace)
                    ts[0].text = new_text
                    for t in ts[1:]:
                        t.text = ''
                    total += 1 if args.first else joined.count(args.find)
                    changed = True
                if changed:
                    replacements[n] = xml_bytes(root)
    if not total:
        print('No occurrences of %r found in shared or inline strings; file not changed.' % args.find)
        return 0
    rewrite_zip(args.file, replacements, out)
    print('Replaced %d occurrence(s); wrote %s' % (total, out))
    return 0


# ---------------------------------------------------------------- validation

def validate_file(path):
    errors = []
    warnings = []
    try:
        zf = zipfile.ZipFile(path, 'r')
    except Exception as e:
        return ['Not a readable ZIP archive: %s' % e], []
    with zf:
        bad = zf.testzip()
        if bad:
            errors.append('Corrupt ZIP member: ' + bad)
        names = set(zf.namelist())
        for req in ('[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/styles.xml'):
            if req not in names:
                errors.append('Missing required part: ' + req)
        parsed = {}
        for n in sorted(names):
            if n.endswith('.xml') or n.endswith('.rels'):
                try:
                    parsed[n] = ET.fromstring(zf.read(n))
                except Exception as e:
                    errors.append('Malformed XML in %s: %s' % (n, e))
        for n, root in parsed.items():
            if not n.endswith('.rels'):
                continue
            base = posixpath.dirname(posixpath.dirname(n))
            for rel in root:
                if not rel.tag.endswith('Relationship'):
                    continue
                if (rel.get('TargetMode') or '').lower() == 'external':
                    continue
                target = (rel.get('Target') or '').split('#')[0]
                if not target:
                    continue
                resolved = resolve_target(base, target)
                if resolved not in names:
                    errors.append('Relationship %s in %s points to a missing part: %s' % (rel.get('Id'), n, resolved))
        ct = parsed.get('[Content_Types].xml')
        if ct is not None:
            defaults = set()
            overrides = set()
            for el in ct:
                tag = el.tag.split('}')[-1]
                if tag == 'Default':
                    defaults.add((el.get('Extension') or '').lower())
                elif tag == 'Override':
                    pn = (el.get('PartName') or '').lstrip('/')
                    overrides.add(pn)
                    if pn not in names:
                        warnings.append('Content-type override for a missing part: /' + pn)
            if 'xl/workbook.xml' not in overrides:
                errors.append('Missing content-type override for /xl/workbook.xml')
            for n in names:
                if n.endswith('/'):
                    continue
                base = posixpath.basename(n)
                ext = base.rsplit('.', 1)[-1].lower() if '.' in base else ''
                if n not in overrides and ext not in defaults:
                    warnings.append('No content type declared for part: ' + n)
        # workbook / sheets / styles
        if 'xl/workbook.xml' in parsed:
            rels = rels_map(zf, 'xl/_rels/workbook.xml.rels')
            sheet_names = set()
            for sh in parsed['xl/workbook.xml'].iter(m('sheet')):
                nm = sh.get('name') or ''
                if not nm:
                    errors.append('Workbook sheet with empty name')
                if len(nm) > 31:
                    errors.append('Sheet name longer than 31 characters: %r' % nm)
                if re.search(r'[\\[\\]:*?/\\\\]', nm):
                    errors.append('Sheet name contains illegal characters: %r' % nm)
                if nm.lower() in sheet_names:
                    errors.append('Duplicate sheet name: %r' % nm)
                sheet_names.add(nm.lower())
                rid = sh.get('{%s}id' % R_NS)
                if rid not in rels:
                    errors.append('Sheet %r references unknown relationship %r' % (nm, rid))
        xf_count = None
        if 'xl/styles.xml' in parsed:
            cell_xfs = parsed['xl/styles.xml'].find(m('cellXfs'))
            if cell_xfs is not None:
                xf_count = len(cell_xfs.findall(m('xf')))
        for n, root in parsed.items():
            if not re.match(r'^xl/worksheets/sheet\\d+\\.xml$', n):
                continue
            for c in root.iter(m('c')):
                ref = c.get('r') or ''
                if not re.match(r'^[A-Z]{1,3}[1-9]\\d*$', ref):
                    errors.append('%s: invalid cell reference %r' % (n, ref))
                s = c.get('s')
                if s is not None and xf_count is not None:
                    try:
                        if int(s) >= xf_count:
                            errors.append('%s: cell %s uses style index %s but only %d styles exist' % (n, ref, s, xf_count))
                    except ValueError:
                        errors.append('%s: cell %s has non-numeric style index %r' % (n, ref, s))
                if c.find(m('v')) is None and c.find(m('is')) is None and c.find(m('f')) is None:
                    pass
    return errors, warnings


def cmd_validate(args):
    errors, warnings = validate_file(args.file)
    for w in warnings:
        print('warning: ' + w)
    if errors:
        for e in errors:
            print('error: ' + e, file=sys.stderr)
        print('INVALID: %d error(s), %d warning(s)' % (len(errors), len(warnings)))
        return 1
    print('OK: %s is a valid .xlsx package (%d warning(s))' % (args.file, len(warnings)))
    return 0


# ---------------------------------------------------------------- recalc

def find_soffice():
    for name in ('soffice', 'libreoffice'):
        p = shutil.which(name)
        if p:
            return p
    for p in ('/Applications/LibreOffice.app/Contents/MacOS/soffice', '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice'):
        if os.path.exists(p):
            return p
    return None


def cmd_recalc(args):
    exe = find_soffice()
    out = args.out or args.file
    if not exe:
        print('Recalculation skipped: no LibreOffice (soffice) found on PATH or in /Applications.')
        print('The workbook sets fullCalcOnLoad so Excel/Numbers recalculates formulas when opened.')
        print('Fallbacks: pass cached values in the create spec (e.g. {"f": "SUM(B2:B3)", "v": 6}), or install LibreOffice and re-run.')
        return 0
    with tempfile.TemporaryDirectory(prefix='xlsx-recalc-') as td:
        profile = 'file://' + os.path.join(td, 'profile').replace(' ', '%20')
        cmd = [exe, '--headless', '--norestore', '-env:UserInstallation=' + profile, '--convert-to', 'xlsx', '--outdir', td, os.path.abspath(args.file)]
        try:
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        except Exception as e:
            print('Recalculation failed: %s' % e, file=sys.stderr)
            return 1
        produced = os.path.join(td, os.path.splitext(os.path.basename(args.file))[0] + '.xlsx')
        if not os.path.exists(produced):
            print('Recalculation failed: LibreOffice did not produce an output file.' + (' ' + res.stderr.decode('utf-8', 'replace').strip() if res.stderr else ''), file=sys.stderr)
            return 1
        if os.path.abspath(produced) != os.path.abspath(out):
            shutil.copyfile(produced, out)
    print('Recalculated formulas and wrote ' + out)
    return 0


# ---------------------------------------------------------------- create CLI

def cmd_create(args):
    spec = None
    base_dir = os.getcwd()
    if args.spec:
        raw = sys.stdin.read() if args.spec == '-' else open(args.spec, 'r', encoding='utf-8').read()
        spec = json.loads(raw)
        if args.spec != '-':
            base_dir = os.path.dirname(os.path.abspath(args.spec))
    elif args.json:
        raw = sys.stdin.read() if args.json == '-' else open(args.json, 'r', encoding='utf-8').read()
        spec = json.loads(raw)
        if args.json != '-':
            base_dir = os.path.dirname(os.path.abspath(args.json))
    elif args.from_csv or args.csv:
        spec = {'sheets': []}
    else:
        print('error: provide --spec FILE, --json FILE, --from-csv FILE or --csv NAME=FILE', file=sys.stderr)
        return 1
    if args.title is not None:
        spec['title'] = args.title
    if args.author is not None:
        spec['author'] = args.author
    for item in args.csv or []:
        if '=' not in item:
            print('error: --csv expects NAME=FILE.csv, got %r' % item, file=sys.stderr)
            return 1
        name, path = item.split('=', 1)
        spec.setdefault('sheets', []).append({'name': name, 'csv': path, 'header': args.header, 'delimiter': args.delimiter})
    if args.from_csv:
        spec.setdefault('sheets', []).append({'name': args.sheet or os.path.splitext(os.path.basename(args.from_csv))[0], 'csv': args.from_csv,
                                              'header': args.header, 'delimiter': args.delimiter})
    write_xlsx(args.output, spec, base_dir)
    print('Wrote %s (%d sheet(s))' % (args.output, len(spec.get('sheets') or [])))
    return 0


def build_parser():
    p = argparse.ArgumentParser(prog='xlsx.py', description='Create, read, edit, validate and recalc Excel .xlsx workbooks (Python stdlib only).')
    sub = p.add_subparsers(dest='cmd')

    r = sub.add_parser('read', help='print sheets as TSV with formulas and cached values (or JSON)')
    r.add_argument('file')
    r.add_argument('--json', action='store_true', help='emit structured JSON')
    r.set_defaults(func=cmd_read)

    c = sub.add_parser('create', help='create a .xlsx from a JSON spec or CSV file(s)')
    c.add_argument('output')
    c.add_argument('--spec', help='JSON spec file, or - for stdin')
    c.add_argument('--json', help='JSON spec file, or - for stdin (alias of --spec)')
    c.add_argument('--from-csv', help='single CSV/TSV file to import as one sheet')
    c.add_argument('--csv', action='append', metavar='NAME=FILE', help='import a CSV file as a named sheet (repeatable)')
    c.add_argument('--sheet', help='sheet name for --from-csv')
    c.add_argument('--header', action='store_true', help='treat the first CSV row as a styled header row')
    c.add_argument('--delimiter', help='CSV delimiter (default: auto-detect , ; tab |)')
    c.add_argument('--title')
    c.add_argument('--author')
    c.set_defaults(func=cmd_create)

    rp = sub.add_parser('replace', help='find/replace text in shared and inline strings')
    rp.add_argument('file')
    rp.add_argument('--find', required=True)
    rp.add_argument('--replace', default='')
    rp.add_argument('--out', help='output path (default: edit in place)')
    rp.add_argument('--first', action='store_true')
    rp.set_defaults(func=cmd_replace)

    rc = sub.add_parser('recalc', help='recalculate formulas with headless LibreOffice when available')
    rc.add_argument('file')
    rc.add_argument('--out', help='output path (default: edit in place)')
    rc.set_defaults(func=cmd_recalc)

    v = sub.add_parser('validate', help='check ZIP structure, XML, relationships, sheet names, refs and style indexes')
    v.add_argument('file')
    v.set_defaults(func=cmd_validate)
    return p


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, 'func', None):
        parser.print_help()
        return 1
    try:
        return args.func(args)
    except BrokenPipeError:
        return 0
    except (zipfile.BadZipFile, KeyError, ET.ParseError, ValueError, OSError) as e:
        print('error: %s' % e, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
`
      },
      {
        path: "reference/xlsx-ooxml.md",
        content: `# XLSX package reference (SpreadsheetML)

A .xlsx workbook is a ZIP of XML parts. Cells are addressed by A1 references; strings are either shared (xl/sharedStrings.xml) or inline (t="inlineStr"); numbers are raw \`<v>\` values; formulas are stored separately from their last cached result.

## Package map

\`\`\`
[Content_Types].xml               Defaults (rels, xml) + Override for workbook, each worksheet, styles, docProps
_rels/.rels                       officeDocument → xl/workbook.xml, core-properties, extended-properties
docProps/core.xml, app.xml       metadata (title, creator, dates; sheet count)
xl/workbook.xml                   <sheets><sheet name="Summary" sheetId="1" r:id="rId1"/>…</sheets> + <calcPr calcId="191029" fullCalcOnLoad="1"/>
xl/_rels/workbook.xml.rels        rIdN → worksheets/sheetN.xml (type …/worksheet), plus styles (type …/styles)
xl/styles.xml                     numFmts, fonts, fills, borders, cellStyleXfs, cellXfs, cellStyles
xl/sharedStrings.xml              optional; <si><t>text</t></si> entries referenced by cells with t="s"
xl/worksheets/sheetN.xml          <worksheet><dimension/><sheetViews/><sheetFormatPr/><cols/><sheetData>…</sheetData></worksheet>
\`\`\`

## Worksheet cell forms

\`\`\`xml
<row r="2" spans="1:4">
  <c r="A2" t="inlineStr"><is><t xml:space="preserve">Jan</t></is></c>
  <c r="B2" s="4"><v>12000.5</v></c>
  <c r="C2" t="s"><v>7</v></c>
  <c r="D2" t="str"><f>A2&amp;" total"</f><v>Jan total</v></c>
  <c r="E2" t="b"><v>1</v></c>
  <c r="F2"><f>SUM(B2:B13)</f><v>27000.5</v></c>
  <c r="G2"><f>AVERAGE(B2:B13)</f></c>
</row>
\`\`\`

- Cell types \`t\`: omitted/number (numeric \`<v>\`), \`s\` (shared string index), \`inlineStr\` (\`<is>\`), \`str\` (formula string result), \`b\` (0/1 boolean), \`e\` (error like \`#DIV/0!\`), \`d\` (ISO date).
- Cell style \`s\` is a zero-based index into \`cellXfs\` in styles.xml. \`cellXfs[0]\` is the default; the bundled helper defines 0 normal, 1 bold, 2 header (white bold on dark blue fill), 3 muted, 4 wrapped, and appends number-format styles on demand.
- Formula text inside \`<f>\` has no leading \`=\` and escapes \`&\`, \`<\`, \`>\` as XML entities. A formula cell may include a cached \`<v>\` from the last calculation; if omitted, viewers show 0/blank until they calculate.
- Shared formulas: a master cell carries \`<f t="shared" ref="B2:B13" si="0">A2*2</f>\`; followers carry \`<f t="shared" si="0"/>\` and their own cached \`<v>\`. Followers inherit the master formula with relative references shifted by row/column offset.
- Array formulas use \`<f t="array" ref="C2:C5">…</f>\` on the master and must be entered/edited carefully; the helper does not generate them.
- Sparse rows: omit empty cells; keep \`r\` on every \`<c>\` and \`<row>\` so readers do not misplace values. Column width is in character units via \`<cols><col min="1" max="1" width="16" customWidth="1"/></cols>\`.
- Freeze panes: \`<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>\` plus a matching \`<selection pane="bottomLeft" …/>\` inside \`<sheetView>\`.

## Formulas and recalculation

OOXML stores formula text, not a calculation engine. Three ways to get correct numbers:

1. **Let the spreadsheet app calculate:** \`<calcPr fullCalcOnLoad="1"/>\` (the helper always writes it) makes Excel and Numbers recalculate on open. Good for deliverables opened by people; readers that do not calculate (previewers, text extractors) see no value.
2. **Provide cached values:** in the JSON spec use \`{"f": "SUM(B2:B3)", "v": 27000.5}\`. The helper writes \`<f>\` and \`<v>\` so the number is visible everywhere. Compute the value yourself carefully if it matters.
3. **Recalculate with LibreOffice:** \`python3 scripts/xlsx.py recalc book.xlsx\` runs headless \`soffice --convert-to xlsx\` when LibreOffice is installed, which evaluates formulas and writes cached \`<v>\` values. Without LibreOffice the command prints a clear skip message and exits 0.

## Styles

\`styles.xml\` child order matters: \`numFmts\` (optional, custom ids start at 164), \`fonts\`, \`fills\` (fill 0 must be \`none\`, fill 1 must be \`gray125\`), \`borders\`, \`cellStyleXfs\`, \`cellXfs\`, \`cellStyles\`, \`dxfs\`, \`tableStyles\`. Common built-in \`numFmtId\` values: 0 General, 1 \`0\`, 2 \`0.00\`, 3 \`#,##0\`, 4 \`#,##0.00\`, 9 \`0%\`, 10 \`0.00%\`, 14 \`mm-dd-yy\`, 49 \`@\` (text). Custom formats such as \`yyyy-mm-dd\` or \`$#,##0.00\` need a \`<numFmt numFmtId="164" formatCode="…"/>\` entry and an \`xf\` referencing it with \`applyNumberFormat="1"\`.

## Editing recipe

1. Unzip: \`unzip -q book.xlsx -d work\`.
2. To change text, edit \`<t>\` in \`xl/sharedStrings.xml\` (applies to every cell using that string!) or the \`<is>\` block for inline strings. \`xlsx.py replace\` edits both but cannot add or remove rows.
3. To add rows or sheets, extend \`sheetData\` / \`xl/workbook.xml\` / workbook rels / content-type Overrides. Copy an existing row structure and keep cell refs sequential. Update \`<dimension ref="A1:D20"/>\` to cover the used range.
4. Repack from inside \`work\`: \`cd work && zip -q -r -X ../out.xlsx '[Content_Types].xml' _rels docProps xl\`.
5. Validate: \`python3 scripts/xlsx.py validate out.xlsx\` then \`read out.xlsx\`. On macOS, \`qlmanage -t -s 900 -o preview out.xlsx\` renders a QuickLook thumbnail.

## Validation checklist

- ZIP opens; \`[Content_Types].xml\`, \`_rels/.rels\`, \`xl/workbook.xml\`, \`xl/styles.xml\` present; all .xml/.rels well-formed.
- Every relationship target exists; every sheet in \`workbook.xml\` resolves via \`xl/_rels/workbook.xml.rels\` to a worksheet part with a content-type Override.
- Sheet names are unique (case-insensitive), at most 31 characters, and contain none of \`[ ] : * ? / \\\`.
- Cell refs are valid A1 style and each cell's \`s\` index is below the number of \`xf\` entries in \`cellXfs\`.
- \`read\` shows the expected sheet names, headers, values and formulas.
`
      },
    ]
  },
  {
    dir: "pdf",
    name: "pdf",
    description: "Read, create, inspect, merge, split and fill PDF files: pure-Python Markdown/text to PDF, pypdf/qpdf/pdfunite fallbacks for merge/split/forms with clear guidance when a backend is missing. Use for PDF deliverables and PDF manipulation.",
    version: SEED_VERSION,
    body: `# PDF files

Use this skill when the user wants to read, inspect, create, merge, split or fill PDF files.

## Reading PDFs

- Use the Read tool on the \`.pdf\` path. Nimbus extracts text with macOS PDFKit page by page, and when a PDF has no text layer (scanned/image pages) it renders pages at 2x and runs Vision OCR. Use page ranges (\`1-5,8\`) for long files.
- Extracted text keeps reading order and page markers but not layout; tables may come out as columns in order. For scanned tables or numbers, double-check values visually when possible.
- You can also attach a PDF to a message; the app extracts its text and adds it to the conversation.
- If extraction fails (encrypted PDF, corrupt file), say so plainly and suggest removing the password or re-exporting the PDF.

## Bundled helper (\`scripts/pdf_tool.py\`)

Run from this skill folder. The helper needs no third-party packages for \`create\` (Markdown/text), \`info\` and \`probe\`; merge/split/forms use \`pypdf\` (or \`PyPDF2\`) when installed and fall back to \`qpdf\` / \`pdfunite\` / \`pdfseparate\` when present. Always check availability first with \`python3 scripts/pdf_tool.py probe\`.

- Create from Markdown: \`python3 scripts/pdf_tool.py create out.pdf --md draft.md --title "Title" --author "Name"\`
- Create from plain text: \`python3 scripts/pdf_tool.py create out.pdf --text "Hello"\` or \`--text-file notes.txt\`
- Create from HTML: \`python3 scripts/pdf_tool.py create out.pdf --html page.html\` (needs Chrome/Chromium/Edge/Brave or wkhtmltopdf; otherwise prints fallbacks)
- Info: \`python3 scripts/pdf_tool.py info file.pdf\` (page count, metadata, form field count)
- Merge: \`python3 scripts/pdf_tool.py merge combined.pdf a.pdf b.pdf\`
- Split/extract: \`python3 scripts/pdf_tool.py split book.pdf --pages "1-3,5" --out excerpt.pdf\` or \`--each --outdir pages --prefix page\`
- Forms: \`python3 scripts/pdf_tool.py forms list form.pdf [--json]\` then \`python3 scripts/pdf_tool.py forms fill form.pdf --data answers.json --out filled.pdf\`
- Rotation/cropping/advanced composition: use a short pypdf script or edit the source HTML and re-export.

### When a backend is missing

The helper degrades explicitly rather than crashing: merge/split/forms print which install (or CLI fallback) enables them and exit non-zero, so you never get a silent fake result. Offer the user the concrete fallback: install pypdf (\`python3 -m pip install --user pypdf\`), or use macOS Preview (Export as PDF, Insert > Page from File, drag pages out of the thumbnail sidebar to split, fill forms and print to flatten).

## Creating good PDFs

1. Outline the content first (title, sections, tables, closing). For reports/one-pagers use Markdown with \`scripts/pdf_tool.py create --md\`; for designed layouts write self-contained HTML (inline CSS, local assets, print-friendly \`@page\` rules) and export with Chrome or the app's export.
2. Keep margins and type readable: body 10-12 pt, headings clearly larger, line length under about 90 characters. The helper uses US Letter, 56 pt side margins and page footers with "Page N of M".
3. Pipe tables are rendered in monospace rows in the pure-Python writer; keep cells short (under ~18 characters) or render tables in HTML for real column layout.
4. Non-ASCII text: the pure-Python writer supports Windows-1252 (accents, dashes, curly quotes, bullets). For CJK, Arabic, emoji or custom fonts, use HTML print/export instead because base-14 fonts cannot embed glyphs.
5. Verify the result: run \`info\`, read the PDF back with the Read tool, and on macOS render a thumbnail (\`qlmanage -t -s 900 -o preview out.pdf\`) to inspect layout.

## Merging, splitting and forms

- Prefer pypdf when available; its output preserves pages and annotations reliably. CLI fallbacks produce equivalent page selections but may drop some interactive features.
- Do not overwrite source PDFs when splitting/merging; write new files with clear names and report the paths.
- For forms, always run \`forms list\` before filling so you use real field names and valid checkbox/radio states (\`/Yes\`, \`/Off\`, or the listed states). Fill, then verify that the output reports the stored values. Values persist as editable fields unless flattened separately.
- Page specs are 1-based and inclusive (\`1-3,5\`, \`4-\`); out-of-range requests error instead of clamping.

## Verification checklist

- [ ] Generated PDF opens and renders (QuickLook thumbnail or viewer); starts with \`%PDF-\`.
- [ ] Page count, headings, tables and page footers look right; text reads back correctly with Read.
- [ ] Merge/split output has exactly the intended pages in order.
- [ ] Filled forms show the intended values; source files preserved.
- [ ] Report absolute output paths, page counts and a short summary; state any backend limitation honestly.
`,
    files: [
      {
        path: "scripts/pdf_tool.py",
        executable: true,
        content: `#!/usr/bin/env python3
"""pdf_tool.py - create, inspect, merge, split and fill PDF forms without mandatory third-party packages.

Uses only the Python standard library for creating simple text/Markdown PDFs and probing the environment.
Merge/split/forms use pypdf (or PyPDF2) when installed, with qpdf / pdfunite / pdfseparate fallbacks and
clear guidance when no backend is available.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

BT = chr(96)
PAGE_W = 612
PAGE_H = 792
MARGIN_X = 56
MARGIN_TOP = 60
MARGIN_BOTTOM = 62
CONTENT_W = PAGE_W - 2 * MARGIN_X


def load_pypdf():
    try:
        import pypdf  # type: ignore
        return pypdf.PdfReader, pypdf.PdfWriter, 'pypdf ' + str(getattr(pypdf, '__version__', ''))
    except Exception:
        pass
    try:
        import PyPDF2  # type: ignore
        return PyPDF2.PdfReader, PyPDF2.PdfWriter, 'PyPDF2 ' + str(getattr(PyPDF2, '__version__', ''))
    except Exception:
        return None, None, ''


def which(name):
    return shutil.which(name)


def run_cmd(cmd):
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if res.returncode != 0:
        msg = res.stderr.decode('utf-8', 'replace').strip() or res.stdout.decode('utf-8', 'replace').strip()
        raise RuntimeError('%s failed: %s' % (cmd[0], msg[-400:]))
    return res


# ================================================================ pure-python PDF writer

FONTS = [('F1', 'Helvetica'), ('F2', 'Helvetica-Bold'), ('F3', 'Helvetica-Oblique'), ('F4', 'Courier'), ('F5', 'Courier-Bold')]


def pdf_string(text):
    data = str(text).encode('cp1252', 'replace')
    out = []
    for b in data:
        ch = chr(b)
        if ch in ('(', ')', '\\\\'):
            out.append('\\\\' + ch)
        elif 32 <= b <= 126:
            out.append(ch)
        else:
            out.append('\\\\%03o' % b)
    return '(' + ''.join(out) + ')'


def text_width(text, font, size):
    if font in ('F4', 'F5'):
        return len(text) * 0.6 * size
    factor = 0.54 if font == 'F2' else 0.5
    return len(text) * factor * size


def wrap_text(text, font, size, max_width):
    words = str(text).split()
    if not words:
        return ['']
    lines = []
    cur = ''
    for word in words:
        cand = (cur + ' ' + word) if cur else word
        if text_width(cand, font, size) <= max_width:
            cur = cand
            continue
        if cur:
            lines.append(cur)
            cur = ''
        while text_width(word, font, size) > max_width and len(word) > 1:
            n = max(1, int(len(word) * max_width / max(1.0, text_width(word, font, size))))
            if n >= len(word):
                n = len(word) - 1
            lines.append(word[:n])
            word = word[n:]
        cur = word
    if cur:
        lines.append(cur)
    return lines or ['']


def clean_inline(text):
    s = str(text)
    s = re.sub(r'\\[([^\\]]+)\\]\\(([^)]+)\\)', lambda mt: '%s (%s)' % (mt.group(1), mt.group(2)), s)
    s = re.sub(r'[*_]{1,3}([^*_]+)[*_]{1,3}', r'\\1', s)
    s = s.replace(BT, '')
    return s


class SimplePdf:
    def __init__(self, title='', author=''):
        self.title = title
        self.author = author
        self.pages = []
        self.ops = []
        self.y = PAGE_H - MARGIN_TOP
        self.new_page(first=True)

    def new_page(self, first=False):
        if not first:
            self.pages.append(self.ops)
        self.ops = []
        self.y = PAGE_H - MARGIN_TOP

    def ensure(self, needed):
        if self.y - needed < MARGIN_BOTTOM:
            self.new_page()

    def color(self, rgb):
        return '%.3f %.3f %.3f rg' % rgb

    def text_op(self, x, y, text, font, size):
        return 'BT /%s %.2f Tf %.2f %.2f Td %s Tj ET' % (font, size, x, y, pdf_string(text))

    def line_op(self, x1, y1, x2, y2, width=0.6, rgb=(0.8, 0.8, 0.8)):
        return '%.3f %.3f %.3f RG %.2f w %.2f %.2f m %.2f %.2f l S' % (rgb[0], rgb[1], rgb[2], width, x1, y1, x2, y2)

    def rect_op(self, x, y, w, h, rgb):
        return '%.3f %.3f %.3f rg %.2f %.2f %.2f %.2f re f' % (rgb[0], rgb[1], rgb[2], x, y, w, h)

    def flow(self, text, font='F1', size=11, leading=1.45, align=None, rgb=(0.11, 0.12, 0.14), space_before=0.0, space_after=5.0):
        self.y -= space_before
        lines = wrap_text(text, font, size, CONTENT_W)
        line_h = size * leading
        for ln in lines:
            self.ensure(line_h)
            if align == 'center':
                x = MARGIN_X + max(0.0, (CONTENT_W - text_width(ln, font, size)) / 2.0)
            else:
                x = MARGIN_X
            self.ops.append(self.color(rgb))
            self.ops.append(self.text_op(x, self.y, ln, font, size))
            self.y -= line_h
        self.y -= space_after

    def indented(self, text, indent, font='F1', size=11, leading=1.45, rgb=(0.11, 0.12, 0.14), bullet=None, space_after=3.0):
        width = CONTENT_W - indent
        lines = wrap_text(text, font, size, width - (text_width(bullet or '', font, size) if bullet else 0))
        line_h = size * leading
        for i, ln in enumerate(lines):
            self.ensure(line_h)
            self.ops.append(self.color(rgb))
            if bullet and i == 0:
                self.ops.append(self.text_op(MARGIN_X, self.y, bullet, font, size))
            self.ops.append(self.text_op(MARGIN_X + indent + (text_width(bullet, font, size) if bullet else 0), self.y, ln, font, size))
            self.y -= line_h
        self.y -= space_after

    def rule(self, space_before=6.0, space_after=8.0):
        self.y -= space_before
        self.ensure(10)
        self.ops.append(self.line_op(MARGIN_X, self.y, PAGE_W - MARGIN_X, self.y))
        self.y -= space_after

    def code_block(self, lines):
        self.y -= 4
        size = 9.0
        line_h = 12.0
        font = 'F4'
        wrapped = []
        for raw in lines:
            raw = raw.replace('\\t', '    ')
            if raw == '':
                wrapped.append('')
            else:
                wrapped.extend(wrap_text(raw, font, size, CONTENT_W - 16))
        if not wrapped:
            wrapped = ['']
        block_h = line_h * len(wrapped) + 10
        self.ensure(block_h)
        top = self.y + 3
        self.ops.append(self.rect_op(MARGIN_X, top - block_h, CONTENT_W, block_h, (0.957, 0.961, 0.969)))
        yy = top - 12
        for ln in wrapped:
            self.ops.append(self.color((0.15, 0.18, 0.22)))
            self.ops.append(self.text_op(MARGIN_X + 8, yy, ln, font, size))
            yy -= line_h
        self.y = top - block_h - 6

    def table_block(self, rows):
        self.y -= 3
        size = 9.0
        line_h = 12.5
        wrapped_rows = []
        for row in rows:
            wrapped_rows.append([' / '.join(wrap_text(cell, 'F4', size, max(40, CONTENT_W / max(1, len(row)) - 10))) for cell in row])
        block_h = line_h * len(wrapped_rows) + 10
        self.ensure(block_h)
        top = self.y + 3
        self.ops.append(self.rect_op(MARGIN_X, top - block_h, CONTENT_W, block_h, (0.957, 0.961, 0.969)))
        yy = top - 12
        for ri, row in enumerate(wrapped_rows):
            line = '  |  '.join(row)
            if ri == 0:
                self.ops.append(self.color((0.12, 0.16, 0.22)))
                self.ops.append(self.text_op(MARGIN_X + 8, yy, line, 'F5', size))
            else:
                self.ops.append(self.color((0.15, 0.18, 0.22)))
                self.ops.append(self.text_op(MARGIN_X + 8, yy, line, 'F4', size))
            yy -= line_h
        self.y = top - block_h - 6

    def add_markdown(self, text):
        lines = str(text).replace('\\r\\n', '\\n').replace('\\r', '\\n').split('\\n')
        i = 0
        para = []

        def flush_para():
            if para:
                self.flow(clean_inline(' '.join(x.strip() for x in para)))
                del para[:]

        while i < len(lines):
            raw = lines[i]
            s = raw.strip()
            if s.startswith(BT * 3):
                flush_para()
                code = []
                i += 1
                while i < len(lines) and not lines[i].strip().startswith(BT * 3):
                    code.append(lines[i])
                    i += 1
                self.code_block(code)
                i += 1
                continue
            if not s:
                flush_para()
                if self.y < PAGE_H - MARGIN_TOP - 1:
                    self.y -= 3
                i += 1
                continue
            mh = re.match(r'^(#{1,6})\\s+(.*)$', s)
            if mh:
                flush_para()
                lvl = len(mh.group(1))
                size = {1: 22.0, 2: 17.0, 3: 14.0, 4: 12.0}.get(lvl, 11.0)
                before = 14.0 if lvl == 1 else (10.0 if lvl == 2 else 8.0)
                after = 6.0 if lvl <= 2 else 4.0
                self.flow(clean_inline(mh.group(2)), font='F2', size=size, leading=1.25, space_before=before, space_after=after,
                          rgb=(0.07, 0.09, 0.15))
                if lvl == 1:
                    self.rule(space_before=0, space_after=8)
                i += 1
                continue
            if re.match(r'^(---+|\\*\\*\\*+|___+)\\s*$', s):
                flush_para()
                self.rule()
                i += 1
                continue
            if s.startswith('|') and i + 1 < len(lines) and re.match(r'^\\s*\\|?\\s*:?-{2,}:?\\s*(\\|\\s*:?-{2,}:?\\s*)*\\|?\\s*$', lines[i + 1]):
                flush_para()
                def cells(line):
                    t = line.strip()
                    if t.startswith('|'):
                        t = t[1:]
                    if t.endswith('|'):
                        t = t[:-1]
                    return [x.strip() for x in t.split('|')]
                table_rows = [cells(raw)]
                i += 2
                while i < len(lines) and lines[i].strip().startswith('|'):
                    table_rows.append(cells(lines[i]))
                    i += 1
                self.ensure(20)
                self.table_block(table_rows)
                continue
            mb = re.match(r'^(\\s*)[-*+]\\s+(.*)$', raw)
            if mb:
                flush_para()
                indent = 20 + (16 if len(mb.group(1).replace('\\t', '    ')) >= 2 else 0)
                self.indented(clean_inline(mb.group(2)), indent, bullet='•' if indent == 20 else '–')
                i += 1
                continue
            mn = re.match(r'^(\\s*)(\\d+)[.)]\\s+(.*)$', raw)
            if mn:
                flush_para()
                num = mn.group(2) + '.'
                self.indented(clean_inline(mn.group(3)), 20, bullet=num)
                i += 1
                continue
            if s.startswith('>'):
                flush_para()
                quote = []
                while i < len(lines) and lines[i].strip().startswith('>'):
                    quote.append(re.sub(r'^\\s*>\\s?', '', lines[i]))
                    i += 1
                self.indented(clean_inline(' '.join(q.strip() for q in quote)), 14, font='F3', rgb=(0.32, 0.35, 0.4), bullet='')
                continue
            para.append(raw)
            i += 1
        flush_para()

    def add_plain(self, text):
        for block in re.split(r'\\n\\s*\\n', str(text).replace('\\r\\n', '\\n').replace('\\r', '\\n')):
            if block.strip():
                self.flow(clean_inline(' '.join(block.split())))

    def to_bytes(self):
        pages = self.pages + [self.ops]
        total = len(pages)
        final_pages = []
        for idx, ops in enumerate(pages):
            footer = 'Page %d of %d' % (idx + 1, total)
            x = MARGIN_X + max(0.0, (CONTENT_W - text_width(footer, 'F1', 8.5)) / 2.0)
            footer_ops = ['0.45 0.47 0.5 rg', 'BT /F1 8.50 Tf %.2f 30 Td %s Tj ET' % (x, pdf_string(footer))]
            if self.title:
                head = self.title[:80]
                hx = PAGE_W - MARGIN_X - text_width(head, 'F1', 8.5)
                footer_ops.insert(0, '0.45 0.47 0.5 rg')
                footer_ops.append('BT /F1 8.50 Tf %.2f %.2f Td %s Tj ET' % (hx, PAGE_H - 36, pdf_string(head)))
            final_pages.append('\\n'.join(ops + footer_ops))
        objects = [None, None]
        font_ids = {}
        for key, base in FONTS:
            font_ids[key] = len(objects) + 1
            objects.append(('<< /Type /Font /Subtype /Type1 /BaseFont /%s /Encoding /WinAnsiEncoding >>' % base).encode('ascii'))
        kid_ids = []
        for content in final_pages:
            data = content.encode('ascii', 'replace')
            cid = len(objects) + 1
            objects.append(b'<< /Length ' + str(len(data)).encode('ascii') + b' >>\\nstream\\n' + data + b'\\nendstream')
            pid = len(objects) + 1
            fonts = ' '.join('/%s %d 0 R' % (k, font_ids[k]) for k, _ in FONTS)
            page = ('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Resources << /Font << %s >> >> /Contents %d 0 R >>'
                    % (PAGE_W, PAGE_H, fonts, cid)).encode('ascii')
            objects.append(page)
            kid_ids.append(pid)
        objects[0] = b'<< /Type /Catalog /Pages 2 0 R >>'
        objects[1] = ('<< /Type /Pages /Kids [%s] /Count %d >>' % (' '.join('%d 0 R' % k for k in kid_ids), len(kid_ids))).encode('ascii')
        info_id = len(objects) + 1
        title_hex = 'FEFF' + (self.title or 'Untitled').encode('utf-16-be').hex().upper()
        author_hex = 'FEFF' + (self.author or '').encode('utf-16-be').hex().upper()
        objects.append(('<< /Producer (Nimbus pdf_tool.py) /Title <%s> /Author <%s> >>' % (title_hex, author_hex)).encode('ascii'))
        out = bytearray(b'%PDF-1.4\\n%\\xe2\\xe3\\xcf\\xd3\\n')
        offsets = [0]
        for i, body in enumerate(objects, 1):
            offsets.append(len(out))
            out += ('%d 0 obj\\n' % i).encode('ascii') + body + b'\\nendobj\\n'
        xref = len(out)
        out += ('xref\\n0 %d\\n' % (len(objects) + 1)).encode('ascii')
        out += b'0000000000 65535 f \\n'
        for off in offsets[1:]:
            out += ('%010d 00000 n \\n' % off).encode('ascii')
        out += ('trailer\\n<< /Size %d /Root 1 0 R /Info %d 0 R >>\\nstartxref\\n%d\\n%%%%EOF\\n' % (len(objects) + 1, info_id, xref)).encode('ascii')
        return bytes(out)


# ================================================================ page spec

def parse_page_spec(spec, count):
    if not spec:
        return list(range(count))
    out = []
    seen = set()
    for part in str(spec).split(','):
        part = part.strip()
        if not part:
            continue
        m = re.match(r'^(\\d+)\\s*-\\s*(\\d*)$', part)
        if m:
            a = int(m.group(1))
            b = int(m.group(2)) if m.group(2) else count
            if a < 1 or b < a or b > count:
                raise ValueError('page range %r is out of bounds for a %d-page document' % (part, count))
            rng = range(a, b + 1)
        elif re.match(r'^\\d+$', part):
            n = int(part)
            if n < 1 or n > count:
                raise ValueError('page %d is out of bounds for a %d-page document' % (n, count))
            rng = [n]
        else:
            raise ValueError('invalid page spec %r (use e.g. "1-3,5")' % part)
        for n in rng:
            if n not in seen:
                seen.add(n)
                out.append(n - 1)
    return out


# ================================================================ backends

def no_backend(action, detail=''):
    print('Cannot %s: no PDF backend is available.' % action)
    if detail:
        print(detail)
    print('Install one of these and re-run:')
    print('  - pypdf (recommended, pure Python):  python3 -m pip install --user pypdf')
    print('  - qpdf (homebrew):                   brew install qpdf')
    print('  - poppler (pdfunite/pdfseparate):    brew install poppler')
    print('macOS fallback without installs: open the PDF in Preview and use File > Export / Insert > Page from File,')
    print('or select pages in the thumbnail sidebar and drag them to the Finder to split.')
    return 2


def write_with_pypdf(Writer, build, out):
    writer = Writer()
    build(writer)
    parent = os.path.dirname(os.path.abspath(out))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = out + '.tmp'
    with open(tmp, 'wb') as fh:
        writer.write(fh)
    os.replace(tmp, out)


def open_reader(Reader, path):
    try:
        return Reader(path)
    except Exception as e:
        raise RuntimeError('cannot open %s as PDF: %s' % (path, e))


def cmd_probe(args):
    Reader, Writer, ver = load_pypdf()
    print('python: %s' % sys.version.split()[0])
    print('pypdf/PyPDF2: %s' % (ver if Reader else 'not installed (merge/split/forms fall back to CLI tools below)'))
    for name in ('qpdf', 'pdfunite', 'pdfseparate', 'gs', 'pdftk', 'soffice', 'wkhtmltopdf'):
        p = which(name)
        print('%s: %s' % (name, p or 'not found'))
    chrome = find_chrome()
    print('chrome/chromium: %s' % (chrome or 'not found'))
    print('pure-python create (Markdown/text): available')
    return 0


def cmd_create(args):
    title = args.title or ''
    author = args.author or ''
    if args.md is not None:
        raw = sys.stdin.read() if args.md == '-' else open(args.md, 'r', encoding='utf-8').read()
        pdf = SimplePdf(title=title, author=author)
        pdf.add_markdown(raw)
    elif args.text_file is not None:
        raw = open(args.text_file, 'r', encoding='utf-8').read()
        pdf = SimplePdf(title=title or os.path.splitext(os.path.basename(args.text_file))[0], author=author)
        pdf.add_plain(raw)
    elif args.text is not None:
        pdf = SimplePdf(title=title, author=author)
        pdf.add_plain(args.text)
    elif args.html is not None:
        chrome = find_chrome()
        if not chrome:
            print('Cannot create PDF from HTML: no Chrome/Chromium/Edge/Brave or wkhtmltopdf found.')
            print('Fallbacks: export from Nimbus artifact PDF export or print the HTML from a browser (Cmd+P > Save as PDF),')
            print('or convert the content to Markdown and run: python3 pdf_tool.py create out.pdf --md file.md')
            return 2
        html = os.path.abspath(args.html)
        out = os.path.abspath(args.output)
        tmp = out + '.tmp.pdf'
        cmd = [chrome, '--headless', '--disable-gpu', '--no-pdf-header-footer', '--print-to-pdf=' + tmp, 'file://' + html]
        try:
            run_cmd(cmd)
        except Exception as e:
            if os.path.exists(tmp):
                os.remove(tmp)
            print('error: HTML to PDF failed: %s' % e, file=sys.stderr)
            return 1
        os.replace(tmp, out)
        print('Wrote %s (HTML via %s)' % (args.output, os.path.basename(chrome)))
        return 0
    else:
        print('error: provide --md FILE, --text TEXT, --text-file FILE or --html FILE', file=sys.stderr)
        return 1
    data = pdf.to_bytes()
    parent = os.path.dirname(os.path.abspath(args.output))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = args.output + '.tmp'
    with open(tmp, 'wb') as fh:
        fh.write(data)
    os.replace(tmp, args.output)
    print('Wrote %s (%d page(s), %d bytes)' % (args.output, len(pdf.pages) + 1, len(data)))
    return 0


def find_chrome():
    for name in ('google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'):
        p = which(name)
        if p:
            return p
    for p in ('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
              '/Applications/Chromium.app/Contents/MacOS/Chromium',
              '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
              '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'):
        if os.path.exists(p):
            return p
    return which('wkhtmltopdf')


def cmd_info(args):
    Reader, Writer, ver = load_pypdf()
    if Reader:
        reader = open_reader(Reader, args.file)
        info = reader.metadata or {}
        print('Pages: %d' % len(reader.pages))
        for key, label in (('/Title', 'Title'), ('/Author', 'Author'), ('/Subject', 'Subject'), ('/Creator', 'Creator'), ('/Producer', 'Producer')):
            val = info.get(key) if hasattr(info, 'get') else None
            if val:
                print('%s: %s' % (label, val))
        try:
            if reader.is_encrypted:
                print('Encrypted: yes')
        except Exception:
            pass
        sizes = []
        for i, page in enumerate(reader.pages[:5], 1):
            try:
                box = page.mediabox
                sizes.append('p%d %.0fx%.0f pt' % (i, float(box.width), float(box.height)))
            except Exception:
                pass
        if sizes:
            print('Page size: ' + ', '.join(sizes))
        try:
            fields = reader.get_fields() or {}
            if fields:
                print('Form fields: %d (run "forms list" for details)' % len(fields))
        except Exception:
            pass
        return 0
    # fallback: count /Type /Page occurrences
    data = open(args.file, 'rb').read()
    count = len(re.findall(rb'/Type\\s*/Page\\b', data))
    print('Pages: ~%d (approximate: counted /Type /Page entries without pypdf)' % count)
    m = re.search(rb'/Title\\s*\\(([^)]*)\\)', data)
    if m:
        print('Title: ' + m.group(1).decode('latin-1', 'replace'))
    if b'/Encrypt' in data:
        print('Encrypted: possibly')
    if b'/AcroForm' in data:
        print('Form fields: this PDF has an AcroForm; install pypdf to list and fill fields')
    print('Note: install pypdf for exact page count, metadata and page sizes: python3 -m pip install --user pypdf')
    return 0


def cmd_merge(args):
    out = args.output
    Reader, Writer, ver = load_pypdf()
    if Reader:
        def build(writer):
            for f in args.inputs:
                reader = open_reader(Reader, f)
                for page in reader.pages:
                    writer.add_page(page)
        write_with_pypdf(Writer, build, out)
        print('Merged %d files into %s (%s)' % (len(args.inputs), out, ver))
        return 0
    qpdf = which('qpdf')
    if qpdf:
        cmd = [qpdf, '--empty', '--pages']
        for f in args.inputs:
            cmd.extend([f, '1-z'])
        cmd.extend(['--', out])
        run_cmd(cmd)
        print('Merged %d files into %s (qpdf)' % (len(args.inputs), out))
        return 0
    pdfunite = which('pdfunite')
    if pdfunite:
        run_cmd([pdfunite] + list(args.inputs) + [out])
        print('Merged %d files into %s (pdfunite)' % (len(args.inputs), out))
        return 0
    return no_backend('merge PDFs')


def cmd_split(args):
    Reader, Writer, ver = load_pypdf()
    if args.each:
        outdir = args.outdir or '.'
        prefix = args.prefix or (os.path.splitext(os.path.basename(args.file))[0] + '-page')
        if not os.path.isdir(outdir):
            os.makedirs(outdir)
        if Reader:
            reader = open_reader(Reader, args.file)
            indices = parse_page_spec(args.pages, len(reader.pages))
            written = []
            for i in indices:
                w = Writer()
                w.add_page(reader.pages[i])
                path = os.path.join(outdir, '%s-%0*d.pdf' % (prefix, max(3, len(str(len(reader.pages)))), i + 1))
                with open(path, 'wb') as fh:
                    w.write(fh)
                written.append(path)
            print('Wrote %d page file(s) to %s (%s)' % (len(written), outdir, ver))
            return 0
        sep = which('pdfseparate')
        if sep:
            data = open(args.file, 'rb').read()
            count = len(re.findall(rb'/Type\\s*/Page\\b', data))
            indices = parse_page_spec(args.pages, count) if count else list(range(10000))
            if args.pages:
                for i in indices:
                    path = os.path.join(outdir, '%s-%03d.pdf' % (prefix, i + 1))
                    run_cmd([sep, '-f', str(i + 1), '-l', str(i + 1), args.file, path])
            else:
                run_cmd([sep, args.file, os.path.join(outdir, prefix + '-%d.pdf')])
            print('Split pages with pdfseparate into %s' % outdir)
            return 0
        return no_backend('split PDF pages')
    if not args.output:
        print('error: provide --out FILE for a page-range split, or --each for one file per page', file=sys.stderr)
        return 1
    out = args.output
    if Reader:
        reader = open_reader(Reader, args.file)
        indices = parse_page_spec(args.pages, len(reader.pages))
        def build(writer):
            for i in indices:
                writer.add_page(reader.pages[i])
        write_with_pypdf(Writer, build, out)
        print('Wrote %d page(s) to %s (%s)' % (len(indices), out, ver))
        return 0
    qpdf = which('qpdf')
    if qpdf:
        spec = args.pages or ('1-' + str(len(re.findall(rb'/Type\\s*/Page\\b', open(args.file, 'rb').read()))))
        run_cmd([qpdf, args.file, '--pages', args.file, spec, '--', out])
        print('Wrote selected pages to %s (qpdf)' % out)
        return 0
    return no_backend('split PDF pages')


def field_info(name, spec):
    ft = str(spec.get('/FT', ''))
    kind = {'/Tx': 'text', '/Btn': 'checkbox/radio', '/Ch': 'choice', '/Sig': 'signature'}.get(ft, ft or 'unknown')
    val = spec.get('/V')
    if val is not None:
        val = str(val)
    states = spec.get('/_States_')
    if states:
        states = [str(s) for s in states]
    opts = spec.get('/_Opt_')
    if opts:
        opts = [str(o) for o in opts]
    out = {'name': name, 'type': kind, 'value': val}
    if states:
        out['states'] = states
    if opts:
        out['options'] = opts
    return out


def naive_form_fields(data):
    names = []
    for m in re.finditer(rb'/T\\s*\\(((?:\\\\.|[^)])*)\\)', data):
        try:
            name = m.group(1).decode('latin-1', 'replace')
        except Exception:
            continue
        if name and name not in names:
            names.append(name)
    return names


def cmd_forms(args):
    Reader, Writer, ver = load_pypdf()
    if args.action == 'list':
        if Reader:
            reader = open_reader(Reader, args.file)
            try:
                fields = reader.get_fields() or {}
            except Exception as e:
                print('error: could not read form fields: %s' % e, file=sys.stderr)
                return 1
            items = [field_info(str(k).lstrip('/') if str(k).startswith('/') else k, v) for k, v in fields.items()]
            if args.json:
                print(json.dumps(items, indent=2, ensure_ascii=False))
                return 0
            if not items:
                print('No fillable form fields found in %s.' % args.file)
                return 0
            print('%d form field(s) in %s:' % (len(items), args.file))
            for it in items:
                line = '  %s  [%s]' % (it['name'], it['type'])
                if it.get('value') not in (None, '', '/Off', 'Off'):
                    line += '  value=%s' % it['value']
                if it.get('states'):
                    line += '  states=%s' % ','.join(it['states'])
                if it.get('options'):
                    line += '  options=%s' % ','.join(it['options'])
                print(line)
            return 0
        data = open(args.file, 'rb').read()
        if b'/AcroForm' not in data:
            print('No AcroForm found in %s.' % args.file)
            return 0
        names = naive_form_fields(data)
        print('This PDF has an AcroForm. Found %d field name(s) (approximate):' % len(names))
        for n in names:
            print('  ' + n)
        print('Install pypdf for field types, states and values: python3 -m pip install --user pypdf')
        return 0
    # fill
    if not Reader:
        return no_backend('fill PDF forms', 'Filling form fields needs pypdf (or fill the form in Preview/Acrobat and export a flattened copy).')
    if not args.data:
        print('error: forms fill needs --data FILE.json (or --set name=value repeatable)', file=sys.stderr)
        return 1
    data = {}
    if args.data:
        data.update(json.loads(open(args.data, 'r', encoding='utf-8').read()))
    for item in args.set or []:
        if '=' not in item:
            print('error: --set expects name=value, got %r' % item, file=sys.stderr)
            return 1
        k, v = item.split('=', 1)
        data[k] = v
    reader = open_reader(Reader, args.file)
    fields = reader.get_fields() or {}
    names = set(str(k) for k in fields.keys())
    unknown = [k for k in data.keys() if k not in names and ('/' + k) not in names]
    if unknown:
        print('warning: these keys are not in the form: ' + ', '.join(unknown), file=sys.stderr)
    # normalize booleans against checkbox states
    values = {}
    for k, v in data.items():
        key = k if k in names else ('/' + k if ('/' + k) in names else k)
        spec = fields.get(key) or fields.get(k) or {}
        if isinstance(v, bool):
            states = spec.get('/_States_') or []
            if v:
                v = '/Yes' if '/Yes' in states or not states else states[0]
            else:
                v = '/Off'
        values[key.lstrip('/') if key.startswith('/') and not key.startswith('//') else key] = v
    # pypdf expects field names without the leading slash as returned by get_fields()
    clean_values = {}
    for k, v in values.items():
        clean_values[str(k).lstrip('/')] = v
    writer = Writer()
    try:
        writer.append(reader)
    except Exception:
        for page in reader.pages:
            writer.add_page(page)
    for page in writer.pages:
        try:
            writer.update_page_form_field_values(page, clean_values, auto_regenerate=False)
        except TypeError:
            writer.update_page_form_field_values(page, clean_values)
    try:
        writer.set_need_appearances_writer(True)
    except Exception:
        pass
    out = args.out or args.file
    parent = os.path.dirname(os.path.abspath(out))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    tmp = out + '.tmp'
    with open(tmp, 'wb') as fh:
        writer.write(fh)
    os.replace(tmp, out)
    # verify
    try:
        check = open_reader(Reader, out).get_fields() or {}
        filled = []
        for k, v in clean_values.items():
            got = check.get(k) or check.get('/' + k) or {}
            filled.append('%s=%s' % (k, got.get('/V', '?')))
        print('Filled %d field(s); wrote %s (%s)' % (len(clean_values), out, ver))
        if filled:
            print('Stored values: ' + ', '.join(filled))
    except Exception:
        print('Filled %d field(s); wrote %s (%s)' % (len(clean_values), out, ver))
    print('If a viewer shows stale values, enable form highlighting or re-open the file; flattened output is not applied.')
    return 0


def build_parser():
    p = argparse.ArgumentParser(prog='pdf_tool.py', description='Create, inspect, merge, split and fill PDFs with graceful fallbacks.')
    sub = p.add_subparsers(dest='cmd')

    pr = sub.add_parser('probe', help='show which PDF backends are available')
    pr.set_defaults(func=cmd_probe)

    c = sub.add_parser('create', help='create a PDF from Markdown, text or HTML (Markdown/text needs no dependencies)')
    c.add_argument('output')
    c.add_argument('--md', help='Markdown file, or - for stdin')
    c.add_argument('--text', help='plain text string')
    c.add_argument('--text-file', help='UTF-8 text file')
    c.add_argument('--html', help='HTML file (uses Chrome/Chromium/Edge/Brave or wkhtmltopdf if available)')
    c.add_argument('--title')
    c.add_argument('--author')
    c.set_defaults(func=cmd_create)

    i = sub.add_parser('info', help='page count and metadata')
    i.add_argument('file')
    i.set_defaults(func=cmd_info)

    mg = sub.add_parser('merge', help='merge PDFs in order')
    mg.add_argument('output')
    mg.add_argument('inputs', nargs='+')
    mg.set_defaults(func=cmd_merge)

    sp = sub.add_parser('split', help='extract a page range (--out) or split into one file per page (--each)')
    sp.add_argument('file')
    sp.add_argument('--pages', help='page range like "1-3,5" (default: all)')
    sp.add_argument('--out', help='output file for page-range extraction')
    sp.add_argument('--each', action='store_true', help='write one PDF per selected page')
    sp.add_argument('--outdir', help='directory for --each (default: current directory)')
    sp.add_argument('--prefix', help='filename prefix for --each')
    sp.set_defaults(func=cmd_split)

    fm = sub.add_parser('forms', help='list or fill AcroForm fields')
    fm.add_argument('action', choices=['list', 'fill'])
    fm.add_argument('file')
    fm.add_argument('--json', action='store_true', help='JSON output for list')
    fm.add_argument('--data', help='JSON file mapping field names to values (fill)')
    fm.add_argument('--set', action='append', metavar='NAME=VALUE', help='field value (repeatable, fill)')
    fm.add_argument('--out', help='output path (default: fill in place)')
    fm.set_defaults(func=cmd_forms)
    return p


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, 'func', None):
        parser.print_help()
        return 1
    try:
        return args.func(args)
    except BrokenPipeError:
        return 0
    except (RuntimeError, ValueError, OSError, json.JSONDecodeError) as e:
        print('error: %s' % e, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
`
      },
      {
        path: "reference/pdf-workflows.md",
        content: `# PDF workflow reference

## Backend matrix (checked by \`python3 scripts/pdf_tool.py probe\`)

| Task | First choice | Fallbacks |
| --- | --- | --- |
| Read text / pages | Nimbus Read tool on the PDF (PDFKit text extraction, Vision OCR fallback for scans) | \`scripts/pdf_tool.py info\` for page count/metadata |
| Create from Markdown/text | \`python3 scripts/pdf_tool.py create out.pdf --md draft.md\` (pure stdlib, no installs) | Build HTML and print/export with Chrome or Nimbus artifact PDF export; \`create --html\` uses Chrome/wkhtmltopdf when present |
| Create from HTML | \`create --html page.html\` (Chrome/Chromium/Edge/Brave or wkhtmltopdf) | Print to PDF from a browser, or convert to Markdown and use \`create --md\` |
| Merge | pypdf / PyPDF2 via \`merge\` | qpdf (\`--empty --pages … 1-z … -- out\`), pdfunite |
| Split / extract pages | pypdf / PyPDF2 via \`split --out\` or \`split --each\` | qpdf \`--pages\`, pdfseparate |
| List form fields | pypdf via \`forms list\` | naive AcroForm scan (names only, no types/states) |
| Fill form fields | pypdf via \`forms fill --data data.json\` | Fill in Preview/Acrobat and export; no other pure-stdlib path |

Install pypdf with \`python3 -m pip install --user pypdf\` (pure Python, works with the system Python) or \`brew install qpdf poppler\` for CLI tools. Never assume a backend exists: the helper prints exactly which one it used or what to install, and exits non-zero when the requested operation cannot be done.

## Creating PDFs (pure Python)

\`SimplePdf\` in \`scripts/pdf_tool.py\` is a tiny PDF 1.4 writer:

- Uses the base-14 fonts Helvetica / Helvetica-Bold / Helvetica-Oblique / Courier / Courier-Bold with WinAnsi encoding, so no font files are embedded. Text outside Windows-1252 is written as \`?\`; for CJK, emoji or embedded fonts, generate HTML and print with Chrome/artifact export instead.
- Pages are US Letter (612 x 792 pt) with 56 pt side margins, 60 pt top and ~30 pt bottom footer ("Page N of M").
- Markdown support: \`#\` headings, paragraphs, \`-\`/\`1.\` lists (one nesting level via indentation), \`>\` quotes, fenced code blocks, pipe tables (rendered as monospace rows) and horizontal rules. Inline markdown markers are stripped; links become \`text (url)\`.
- Escape text passed directly to content streams: backslash, \`(\` and \`)\` are escaped; bytes outside printable ASCII are emitted as octal escapes. Non-ASCII source text is encoded as cp1252 (WinAnsi) so accents such as é, ü, curly quotes, dashes and bullets render correctly.
- The xref table uses exact 20-byte entries (\`%010d 00000 n \\n\`) and offsets measured in bytes; the trailer references \`/Root\` and \`/Info\` (UTF-16BE hex strings for title/author).

For branded or multi-column PDFs, author a self-contained HTML page (inline CSS, local/embedded fonts, labels for accessibility), open/export it to PDF, then verify page count with \`info\` and re-read text with the Read tool.

## Merge, split and rotate recipes

\`bash
# merge (pypdf → qpdf → pdfunite; first available wins)
python3 scripts/pdf_tool.py merge combined.pdf cover.pdf body.pdf appendix.pdf

# extract pages 1-3 and 5 into a new file
python3 scripts/pdf_tool.py split book.pdf --pages "1-3,5" --out excerpt.pdf

# one PDF per page (or per selected page)
python3 scripts/pdf_tool.py split book.pdf --each --outdir pages --prefix chapter
\`

- Page ranges are 1-based and inclusive; \`3-\` means from page 3 to the end; duplicates are ignored; out-of-range pages raise an error instead of silently clamping.
- Merging keeps each source page's size and orientation; mixed page sizes are valid PDF but may look inconsistent when printed — mention it if it matters.
- Split/extract copies pages as they are; annotations and form fields are carried over by pypdf on copied pages, but JavaScript actions may not be. Verify forms after splitting.
- Rotating or cropping pages: with pypdf, set \`page.rotate(90)\` or modify \`page.mediabox\` on a \`PdfWriter\` copy in a small ad-hoc Python script, or use Preview's Rotate tool and save.

## Form fields

\`bash
python3 scripts/pdf_tool.py forms list form.pdf
python3 scripts/pdf_tool.py forms list form.pdf --json > fields.json
python3 scripts/pdf_tool.py forms fill form.pdf --data answers.json --out filled.pdf
python3 scripts/pdf_tool.py forms fill form.pdf --set Name="Ada Lovelace" --set Agree=/Yes --out filled.pdf
\`

- Field names come from the PDF's AcroForm; run \`forms list\` first. Text fields accept strings. Checkboxes/radios expect an on-state from the field's \`states@@ list (commonly \`/Yes\`); \`true\` picks \`/Yes\` (or the first state) and \`false\` picks \`/Off\`. Choice fields take one of their \`options\`.
- \`fill\` writes values into the existing fields, sets NeedAppearances so viewers redraw them, then re-reads the output and prints stored values. It does not flatten the form; if the recipient should not edit fields, flatten in Preview/Acrobat or print to a new PDF.
- Without pypdf the tool lists field names approximately and refuses to fill, explaining the install/fallback path. Do not claim a form was filled unless the verification line shows the expected values.

## Reading and verifying

- Nimbus Read on a .pdf path extracts text page by page (PDFKit), and for scanned or image-only PDFs falls back to Vision OCR on 2x-rendered pages. Use page ranges (\`pages\`) for long documents.
- OCR is not perfect: check numbers, names and signatures manually before relying on them.
- Verify generated PDFs by opening them or reading them back; check that page count, headings, tables and form values survived.

## Validation checklist

- [ ] File starts with \`%PDF-\` and ends with \`%%EOF\`; a PDF viewer/QuickLook thumbnail renders without errors.
- [ ] Page count and page size match intent (\`pdf_tool.py info\`).
- [ ] Text extraction via Read shows headings, body, tables and special characters in order.
- [ ] Merged/split outputs contain exactly the expected pages in the expected order; source files are unchanged unless the user asked for in-place edits.
- [ ] Filled forms report the intended values; note that fields remain editable unless flattened.
`
      },
    ]
  },
  {
    dir: "design-systems",
    name: "design-systems",
    description: "Author and validate reusable design systems (tokens.json, tokens.css, README, self-contained preview, fonts/assets): colour scales, light/dark themes, typography, spacing, WCAG contrast checks; importable under Settings -> Design systems. Use for brand kits, style guides and tokens.",
    version: SEED_VERSION,
    body: `# Design system authoring

Use this skill when the user asks for a brand kit, style guide, design tokens, colour palette, typography system, component guidelines or a design-system folder to import into Nimbus (Settings → Design systems).

## Fast path (bundled helper)

\`scripts/scaffold.py\` (Python 3 standard library only) builds and validates a complete, importable folder:

\`\`\`bash
python3 scripts/scaffold.py create ./acme-brand --name "Acme" --primary "#2563EB" --accent "#F59E0B" \\
  --neutral "#64748B" --heading-font "Inter" --body-font "Inter" --radius 10
python3 scripts/scaffold.py validate ./acme-brand
python3 scripts/scaffold.py contrast "#2563EB" "#FFFFFF"
\`\`\`

It writes \`tokens.json\`, \`tokens.css\`, \`README.md\`, \`preview.html\` and \`assets/README.md\`, and refuses to overwrite a non-empty folder unless \`--force\` is passed. The full token schema and CSS mapping are in \`reference/design-system-spec.md\`.

## Workflow

1. **Decide the brief from what the user gave you.** Reuse their colours/fonts/name if provided. Otherwise pick sensible defaults and state them: one primary brand colour, one accent, a cool/neutral grey family, Inter or system fonts, a 10 px base radius. Do not block on questions when reasonable defaults work.
2. **Choose colours with contrast in mind.** Prefer a base primary around 4.5:1 against white (or a lighter step for dark-theme accents). Use the helper's 11-step scales (50-950) instead of inventing arbitrary hexes; adjust the base if \`validate\` warns about accent-on-background readability.
3. **Generate the scaffold**, then edit \`tokens.json\` for anything the CLI doesn't cover (component-level tokens, extra text styles, custom breakpoints, fonts). Mirror every token change in \`tokens.css\` (or regenerate when only basic options changed).
4. **Document it in README.md**: one-paragraph brand summary, colour tables, typography, spacing/radius, component usage and accessibility notes. Keep the first heading \`# <Name>\` because Nimbus strips it when summarising the design system.
5. **Preview and verify**: open \`preview.html\` in a browser (or \`qlmanage -t -s 900 -o preview preview.html\` on macOS), then run \`validate\` and fix every error; explain or eliminate warnings.
6. **Tell the user how to use it**: import the folder under Settings → Design systems, set it as default, and reference tokens by name (\`--ds-color-primary\`, \`--ds-space-4\`, \`--ds-radius-md\`). Report the absolute folder path and the palette/type choices.

## Design guidance

- **Tokens, not one-off values.** Everything in CSS and components should reference \`var(--ds-…)\`; if a value is used twice, make it a token.
- **Semantic roles over raw scales.** \`--ds-color-bg/surface/border/text/text-muted/primary/on-primary/accent/on-accent\` let light/dark themes swap cleanly. Include semantic status colours (success, warning, danger, info) in both themes with readable contrast.
- **Type scale:** a modular-ish scale (12, 14, 16, 18, 22, 28, 36, 48) with 4-5 text styles (display, h1/h2/h3, body, bodySmall, caption, code). Pair line-height 1.2-1.35 for headings with 1.5-1.7 for body.
- **Spacing and shape:** 4 px base grid (4, 8, 12, 16, 24, 32, 40, 48, 64), radius scale from small controls to cards/pills, three shadow levels plus a focus ring, motion durations 120/200/320 ms with one standard easing.
- **Accessibility is a requirement, not a note.** Normal text needs >= 4.5:1 contrast, large text >= 3:1, focus states must be visible, status must not rely on colour alone, and reduced-motion users must be respected. \`validate\` computes the core pairs.
- **No external dependencies in the folder.** No CDN links, remote fonts or network calls: Nimbus copies the folder locally and previews may run offline with a strict CSP. Fonts go in \`assets/fonts/\` with local \`@font-face\` rules in tokens.css; logos in \`assets/images/\`.
- **Self-contained preview.** \`preview.html\` should show swatches, both themes, type specimens, buttons, inputs, cards, badges, spacing, radii and shadows using only \`tokens.css\` plus inline CSS. No inline scripts (some viewers block them).

## Editing an existing design system

- Run \`validate\` first and read \`tokens.json\` before changing anything; preserve naming and structure the user already relies on.
- Change the base colour/scale and regenerate the derived steps rather than patching individual shades, then recompute \`onPrimary\`/\`onAccent\` against the new fills.
- Keep \`tokens.json\` compact (under ~12 KB): Nimbus passes only the first 4-5 KB of \`tokens.json\` to the assistant as the default design system, so put colour, typography and core spacing near the top and avoid duplicated data.
- Update README tables and preview together with tokens; stale docs are worse than no docs. Re-run \`validate\` afterwards.

## Quality checklist

- [ ] \`validate\` exits 0: tokens schema valid, CSS variables all defined, README and preview present, no remote resources, contrast checks pass.
- [ ] Colour scales are complete and consistent; light and dark themes both look intentional and readable.
- [ ] README explains how to use tokens and component classes and how to import into Nimbus.
- [ ] \`preview.html\` renders both themes without external requests or scripts.
- [ ] Fonts/images, if any, live under \`assets/\` and are referenced by relative path.
- [ ] Final message gives the absolute folder path, palette and type choices, validation result, and the import steps.
`,
    files: [
      {
        path: "scripts/scaffold.py",
        executable: true,
        content: `#!/usr/bin/env python3
"""scaffold.py - scaffold and validate a reusable design-system folder (tokens.json, tokens.css, README.md, preview.html).

Subcommands: create, validate, contrast.
Uses only the Python 3 standard library.
"""
import argparse
import datetime
import json
import os
import re
import sys
from xml.sax.saxutils import escape as _esc

SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]
MIX_TOWARD = {50: ('white', 0.95), 100: ('white', 0.90), 200: ('white', 0.75), 300: ('white', 0.55), 400: ('white', 0.28),
              500: None, 600: ('black', 0.14), 700: ('black', 0.30), 800: ('black', 0.46), 900: ('black', 0.62), 950: ('black', 0.76)}
THEME_KEYS = ['bg', 'surface', 'border', 'text', 'textMuted', 'primary', 'onPrimary', 'primaryHover', 'primarySoft',
              'accent', 'onAccent', 'success', 'warning', 'danger', 'info']
CONTRAST_PAIRS = [('text', 'bg'), ('text', 'surface'), ('textMuted', 'bg'), ('textMuted', 'surface'),
                  ('onPrimary', 'primary'), ('onAccent', 'accent')]


def esc(s):
    return _esc(str(s))


def attr(s):
    return _esc(str(s), {'"': '&quot;'})


def hex6(value, fallback):
    s = str(value or '').strip().lstrip('#')
    if re.match(r'^[0-9a-fA-F]{6}$', s):
        return '#' + s.upper()
    if re.match(r'^[0-9a-fA-F]{3}$', s):
        return '#' + ''.join(c + c for c in s).upper()
    if fallback:
        return hex6(fallback, None)
    raise ValueError('Invalid colour %r (use #RGB or #RRGGBB)' % (value,))


def rgb_of(hex_color):
    h = hex_color.lstrip('#')
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def to_hex(r, g, b):
    return '#%02X%02X%02X' % (max(0, min(255, int(round(r)))), max(0, min(255, int(round(g)))), max(0, min(255, int(round(b)))))


def mix(color_a, color_b, t):
    """Mix colour a toward colour b by t in 0..1."""
    ra, ga, ba = rgb_of(color_a)
    rb, gb, bb = rgb_of(color_b)
    return to_hex(ra + (rb - ra) * t, ga + (gb - ga) * t, ba + (bb - ba) * t)


def relative_luminance(hex_color):
    vals = []
    for c in rgb_of(hex_color):
        s = c / 255.0
        vals.append(s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4)
    return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2]


def contrast_ratio(a, b):
    la, lb = relative_luminance(a), relative_luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def pick_text(bg):
    white_ratio = contrast_ratio('#FFFFFF', bg)
    dark_ratio = contrast_ratio('#0B1220', bg)
    return '#FFFFFF' if white_ratio >= dark_ratio else '#0B1220'


def make_scale(base):
    out = {}
    for shade in SHADES:
        rule = MIX_TOWARD[shade]
        if rule is None:
            out[str(shade)] = base
        else:
            toward, t = rule
            # mixing toward black/white in sRGB is predictable and keeps hue
            out[str(shade)] = mix(base, '#FFFFFF' if toward == 'white' else '#000000', t)
    return out


def build_tokens(opts):
    primary = hex6(opts['primary'], '#2563EB')
    accent = hex6(opts['accent'], '#F59E0B')
    neutral = hex6(opts['neutral'], '#64748B')
    brand = make_scale(primary)
    accent_scale = make_scale(accent)
    neutral_scale = make_scale(neutral)
    radius = int(opts.get('baseRadius', 10))
    heading_font = str(opts.get('headingFont') or 'Inter')
    body_font = str(opts.get('bodyFont') or 'Inter')

    def font_stack(name):
        if name.lower() in ('system', 'system-ui', 'sans-serif'):
            return 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
        return '"%s", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' % name

    light = {
        'bg': '#FFFFFF',
        'surface': neutral_scale['50'],
        'border': neutral_scale['200'],
        'text': neutral_scale['900'],
        'textMuted': neutral_scale['600'],
        'primary': brand['600'],
        'onPrimary': pick_text(brand['600']),
        'primaryHover': brand['700'],
        'primarySoft': brand['50'],
        'accent': accent_scale['600'],
        'onAccent': pick_text(accent_scale['600']),
        'success': '#15803D',
        'warning': '#B45309',
        'danger': '#B91C1C',
        'info': '#0369A1',
    }
    dark = {
        'bg': neutral_scale['950'],
        'surface': neutral_scale['900'],
        'border': neutral_scale['800'],
        'text': neutral_scale['50'],
        'textMuted': neutral_scale['300'],
        'primary': brand['400'],
        'onPrimary': pick_text(brand['400']),
        'primaryHover': brand['300'],
        'primarySoft': mix(brand['500'], neutral_scale['950'], 0.78),
        'accent': accent_scale['400'],
        'onAccent': pick_text(accent_scale['400']),
        'success': '#4ADE80',
        'warning': '#FBBF24',
        'danger': '#F87171',
        'info': '#38BDF8',
    }
    tokens = {
        'name': str(opts.get('name') or 'Untitled design system'),
        'description': str(opts.get('description') or 'Design tokens, themes and component guidance generated for a consistent product look.'),
        'version': '1.0.0',
        'color': {
            'brand': brand,
            'accent': accent_scale,
            'neutral': neutral_scale,
            'semantic': {'success': light['success'], 'warning': light['warning'], 'danger': light['danger'], 'info': light['info']},
            'themes': {'light': light, 'dark': dark},
        },
        'typography': {
            'fontFamily': {
                'heading': font_stack(heading_font),
                'body': font_stack(body_font),
                'mono': 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace',
            },
            'fontSize': {'xs': '12px', 'sm': '14px', 'md': '16px', 'lg': '18px', 'xl': '22px', '2xl': '28px', '3xl': '36px', '4xl': '48px'},
            'fontWeight': {'regular': 400, 'medium': 500, 'semibold': 600, 'bold': 700},
            'lineHeight': {'tight': 1.2, 'snug': 1.35, 'normal': 1.5, 'relaxed': 1.7},
            'letterSpacing': {'tight': '-0.02em', 'normal': '0', 'wide': '0.04em'},
            'textStyles': {
                'display': {'fontFamily': 'heading', 'fontSize': '4xl', 'fontWeight': 700, 'lineHeight': 1.05, 'letterSpacing': 'tight'},
                'h1': {'fontFamily': 'heading', 'fontSize': '3xl', 'fontWeight': 700, 'lineHeight': 1.15, 'letterSpacing': 'tight'},
                'h2': {'fontFamily': 'heading', 'fontSize': '2xl', 'fontWeight': 600, 'lineHeight': 1.2, 'letterSpacing': 'normal'},
                'h3': {'fontFamily': 'heading', 'fontSize': 'xl', 'fontWeight': 600, 'lineHeight': 1.3, 'letterSpacing': 'normal'},
                'body': {'fontFamily': 'body', 'fontSize': 'md', 'fontWeight': 400, 'lineHeight': 1.5, 'letterSpacing': 'normal'},
                'bodySmall': {'fontFamily': 'body', 'fontSize': 'sm', 'fontWeight': 400, 'lineHeight': 1.45, 'letterSpacing': 'normal'},
                'caption': {'fontFamily': 'body', 'fontSize': 'xs', 'fontWeight': 500, 'lineHeight': 1.35, 'letterSpacing': 'wide'},
                'code': {'fontFamily': 'mono', 'fontSize': 'sm', 'fontWeight': 400, 'lineHeight': 1.5, 'letterSpacing': 'normal'},
            },
        },
        'space': {'0': '0', '1': '4px', '2': '8px', '3': '12px', '4': '16px', '5': '20px', '6': '24px', '7': '32px', '8': '40px', '9': '48px', '10': '64px'},
        'radius': {'none': '0', 'xs': '4px', 'sm': '6px', 'md': '%dpx' % radius, 'lg': '%dpx' % (radius + 6), 'xl': '%dpx' % (radius + 12), 'full': '9999px'},
        'shadow': {
            'sm': '0 1px 2px rgba(15, 23, 42, 0.08)',
            'md': '0 4px 12px rgba(15, 23, 42, 0.10)',
            'lg': '0 16px 40px rgba(15, 23, 42, 0.16)',
            'focus': '0 0 0 3px ' + mix(brand['500'], '#FFFFFF', 0.6),
        },
        'motion': {
            'duration': {'instant': '0ms', 'fast': '120ms', 'normal': '200ms', 'slow': '320ms'},
            'easing': {'standard': 'cubic-bezier(0.2, 0, 0, 1)', 'emphasized': 'cubic-bezier(0.2, 0.8, 0.2, 1)', 'exit': 'cubic-bezier(0.4, 0, 1, 1)'},
        },
        'breakpoints': {'sm': '640px', 'md': '768px', 'lg': '1024px', 'xl': '1280px', '2xl': '1536px'},
        'components': {
            'button': {'radius': 'md', 'paddingX': '4', 'paddingY': '2', 'fontWeight': 600, 'fontSize': 'sm', 'transition': 'fast standard'},
            'input': {'radius': 'md', 'paddingX': '3', 'paddingY': '2', 'border': 'border', 'background': 'surface', 'focusRing': 'shadow.focus'},
            'card': {'radius': 'lg', 'padding': '6', 'background': 'surface', 'border': 'border', 'shadow': 'sm'},
            'badge': {'radius': 'full', 'paddingX': '2', 'paddingY': '1', 'fontSize': 'xs', 'fontWeight': 600},
        },
    }
    return tokens


# ---------------------------------------------------------------- CSS / README / preview generation

def css_var(name):
    return '--ds-' + re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def tokens_css(tokens):
    c = tokens['color']
    lines = [':root {']
    for family in ('brand', 'accent', 'neutral'):
        for shade in SHADES:
            lines.append('  --ds-color-%s-%d: %s;' % (family, shade, c[family][str(shade)]))
    lines.append('')
    for k, v in c['semantic'].items():
        lines.append('  --ds-color-%s: %s;' % (k, v))
    lines.append('')
    t = tokens['typography']
    for k, v in t['fontFamily'].items():
        lines.append('  --ds-font-%s: %s;' % (k, v))
    for k, v in t['fontSize'].items():
        lines.append('  --ds-font-size-%s: %s;' % (k, v))
    for k, v in t['fontWeight'].items():
        lines.append('  --ds-font-weight-%s: %s;' % (k, v))
    for k, v in t['lineHeight'].items():
        lines.append('  --ds-line-height-%s: %s;' % (k, v))
    for k, v in t['letterSpacing'].items():
        lines.append('  --ds-letter-spacing-%s: %s;' % (k, v))
    lines.append('')
    for k, v in tokens['space'].items():
        lines.append('  --ds-space-%s: %s;' % (k, v))
    for k, v in tokens['radius'].items():
        lines.append('  --ds-radius-%s: %s;' % (k, v))
    for k, v in tokens['shadow'].items():
        lines.append('  --ds-shadow-%s: %s;' % (k, v))
    for k, v in tokens['motion']['duration'].items():
        lines.append('  --ds-duration-%s: %s;' % (k, v))
    for k, v in tokens['motion']['easing'].items():
        lines.append('  --ds-ease-%s: %s;' % (k, v))
    lines.append('}')
    lines.append('')
    lines.append('/* Theme tokens: light is the default, dark applies via [data-theme="dark"] or prefers-color-scheme */')
    lines.append(':root, [data-theme="light"] {')
    for k in THEME_KEYS:
        lines.append('  --ds-color-%s: %s;' % (re.sub(r'([A-Z])', lambda m: '-' + m.group(1).lower(), k), c['themes']['light'][k]))
    lines.append('  color-scheme: light;')
    lines.append('}')
    lines.append('')
    lines.append('@media (prefers-color-scheme: dark) {')
    lines.append('  :root:not([data-theme="light"]) {')
    for k in THEME_KEYS:
        lines.append('    --ds-color-%s: %s;' % (re.sub(r'([A-Z])', lambda m: '-' + m.group(1).lower(), k), c['themes']['dark'][k]))
    lines.append('  }')
    lines.append('}')
    lines.append('')
    lines.append('[data-theme="dark"] {')
    for k in THEME_KEYS:
        lines.append('  --ds-color-%s: %s;' % (re.sub(r'([A-Z])', lambda m: '-' + m.group(1).lower(), k), c['themes']['dark'][k]))
    lines.append('  color-scheme: dark;')
    lines.append('}')
    lines.append('')
    lines.append('/* Component recipes built only from tokens */')
    lines.append('.ds-button {')
    lines.append('  display: inline-flex; align-items: center; justify-content: center; gap: var(--ds-space-2);')
    lines.append('  min-height: 36px; padding: var(--ds-space-2) var(--ds-space-4);')
    lines.append('  border: 1px solid transparent; border-radius: var(--ds-radius-md);')
    lines.append('  background: var(--ds-color-primary); color: var(--ds-color-on-primary);')
    lines.append('  font-family: var(--ds-font-body); font-size: var(--ds-font-size-sm); font-weight: var(--ds-font-weight-semibold);')
    lines.append('  cursor: pointer; transition: background var(--ds-duration-fast) var(--ds-ease-standard), transform var(--ds-duration-fast) var(--ds-ease-standard);')
    lines.append('}')
    lines.append('.ds-button:hover { background: var(--ds-color-primary-hover); }')
    lines.append('.ds-button:active { transform: translateY(1px); }')
    lines.append('.ds-button:focus-visible { outline: none; box-shadow: var(--ds-shadow-focus); }')
    lines.append('.ds-button--secondary { background: var(--ds-color-surface); color: var(--ds-color-text); border-color: var(--ds-color-border); }')
    lines.append('.ds-button--secondary:hover { background: var(--ds-color-primary-soft); }')
    lines.append('.ds-button--ghost { background: transparent; color: var(--ds-color-primary); }')
    lines.append('.ds-button--ghost:hover { background: var(--ds-color-primary-soft); }')
    lines.append('.ds-input {')
    lines.append('  width: 100%; box-sizing: border-box; min-height: 38px; padding: var(--ds-space-2) var(--ds-space-3);')
    lines.append('  border: 1px solid var(--ds-color-border); border-radius: var(--ds-radius-md);')
    lines.append('  background: var(--ds-color-surface); color: var(--ds-color-text);')
    lines.append('  font-family: var(--ds-font-body); font-size: var(--ds-font-size-sm);')
    lines.append('}')
    lines.append('.ds-input:focus { outline: none; border-color: var(--ds-color-primary); box-shadow: var(--ds-shadow-focus); }')
    lines.append('.ds-card {')
    lines.append('  padding: var(--ds-space-6); border-radius: var(--ds-radius-lg); background: var(--ds-color-surface);')
    lines.append('  border: 1px solid var(--ds-color-border); box-shadow: var(--ds-shadow-sm); color: var(--ds-color-text);')
    lines.append('}')
    lines.append('.ds-badge {')
    lines.append('  display: inline-flex; align-items: center; padding: var(--ds-space-1) var(--ds-space-2); border-radius: var(--ds-radius-full);')
    lines.append('  background: var(--ds-color-primary-soft); color: var(--ds-color-primary);')
    lines.append('  font-family: var(--ds-font-body); font-size: var(--ds-font-size-xs); font-weight: var(--ds-font-weight-semibold);')
    lines.append('}')
    lines.append('')
    return '\\n'.join(lines)


def readme_md(tokens):
    c = tokens['color']
    t = tokens['typography']
    lines = [
        '# ' + tokens['name'],
        '',
        tokens['description'],
        '',
        '## Quick start',
        '',
        'Include @@BT@@tokens.css@@BT@@ and use the variables on @@BT@@:root@@BT@@ (light) or add @@BT@@data-theme="dark"@@BT@@ to a container or @@BT@@<html>@@BT@@.',
        '',
        '@@BT@@@@BT@@@@BT@@@@BT@@html',
        '<link rel="stylesheet" href="tokens.css">',
        '<button class="ds-button">Primary action</button>',
        '@@BT@@@@BT@@@@BT@@@@BT@@',
        '',
        'In Nimbus: Settings → Design systems → Add folder, then copy this folder (or run @@BT@@scaffold.py validate@@BT@@ first). @@BT@@tokens.json@@BT@@ is what the assistant reads as the default design system.',
        '',
        '## Colour',
        '',
        '| Token | ' + ' | '.join(str(s) for s in SHADES) + ' |',
        '| --- | ' + ' | '.join('---' for _ in SHADES) + ' |',
    ]
    for family in ('brand', 'accent', 'neutral'):
        lines.append('| %s | %s |' % (family, ' | '.join(c[family][str(s)] for s in SHADES)))
    lines += ['', '### Themes', '', '| Role | Light | Dark | Contrast (light / dark) |', '| --- | --- | --- | --- |']
    for key in ('bg', 'surface', 'border', 'text', 'textMuted', 'primary', 'onPrimary', 'primaryHover', 'primarySoft', 'accent', 'onAccent'):
        lv, dv = c['themes']['light'][key], c['themes']['dark'][key]
        pairs = dict(CONTRAST_PAIRS)
        extra = ''
        for fg, bg in CONTRAST_PAIRS:
            if key == fg:
                extra = '%.2f / %.2f on %s' % (contrast_ratio(lv, c['themes']['light'][bg]), contrast_ratio(dv, c['themes']['dark'][bg]), bg)
        lines.append('| %s | @@BT@@%s@@BT@@ | @@BT@@%s@@BT@@ | %s |' % (key, lv, dv, extra))
    lines += [
        '',
        '## Typography',
        '',
        '- Heading font: @@BT@@%s@@BT@@' % t['fontFamily']['heading'],
        '- Body font: @@BT@@%s@@BT@@' % t['fontFamily']['body'],
        '- Scale: ' + ', '.join('@@BT@@%s@@BT@@ %s' % (k, v) for k, v in t['fontSize'].items()),
        '- Weights: ' + ', '.join('@@BT@@%s@@BT@@ %s' % (k, v) for k, v in t['fontWeight'].items()),
        '- Text styles: ' + ', '.join('@@BT@@%s@@BT@@' % k for k in t['textStyles'].keys()),
        '',
        '## Spacing, radius, shadow',
        '',
        '- Space scale: ' + ', '.join('@@BT@@%s@@BT@@=%s' % (k, v) for k, v in tokens['space'].items()),
        '- Radius: ' + ', '.join('@@BT@@%s@@BT@@=%s' % (k, v) for k, v in tokens['radius'].items()),
        '- Shadows: @@BT@@sm@@BT@@, @@BT@@md@@BT@@, @@BT@@lg@@BT@@, @@BT@@focus@@BT@@',
        '- Motion: ' + ', '.join('@@BT@@%s@@BT@@=%s' % (k, v) for k, v in tokens['motion']['duration'].items()) + '; easings @@BT@@standard@@BT@@, @@BT@@emphasized@@BT@@, @@BT@@exit@@BT@@',
        '',
        '## Components',
        '',
        '| Component | Guidance |',
        '| --- | --- |',
        '| Button | Radius @@BT@@var(--ds-radius-md)@@BT@@, padding @@BT@@var(--ds-space-2) var(--ds-space-4)@@BT@@, primary uses @@BT@@--ds-color-primary@@BT@@ with @@BT@@--ds-color-on-primary@@BT@@ text. Secondary/ghost variants reuse surface and primary-soft tokens. |',
        '| Input | @@BT@@--ds-color-surface@@BT@@ background, @@BT@@--ds-color-border@@BT@@ border, focus ring @@BT@@--ds-shadow-focus@@BT@@. Always pair with a @@BT@@<label>@@BT@@. |',
        '| Card | @@BT@@--ds-radius-lg@@BT@@, @@BT@@--ds-space-6@@BT@@ padding, @@BT@@--ds-color-surface@@BT@@ background, @@BT@@--ds-shadow-sm@@BT@@. |',
        '| Badge | Pill radius, primary-soft background with primary text; use semantic colours for status. |',
        '',
        '## Adding fonts and assets',
        '',
        '- Put @@BT@@.woff2@@BT@@/@@BT@@.ttf@@BT@@/@@BT@@.otf@@BT@@ files under @@BT@@assets/fonts/@@BT@@ and declare them with local @@BT@@@font-face@@BT@@ rules (no external URLs).',
        '- Put logos and illustrations under @@BT@@assets/images/@@BT@@ (SVG, PNG, WebP).',
        '- Keep @@BT@@tokens.json@@BT@@ as the source of truth; update @@BT@@tokens.css@@BT@@ and @@BT@@preview.html@@BT@@ together, then run @@BT@@python3 scaffold.py validate .@@BT@@.',
        '',
        '## Accessibility',
        '',
        'Text pairs are checked against WCAG 2.1 AA contrast (>= 4.5:1 for normal text): body text on background and surface, muted text on background and surface, and label text on primary and accent fills. Do not rely on colour alone for status: pair it with text or an icon. Keep focus rings visible (@@BT@@--ds-shadow-focus@@BT@@) and respect @@BT@@prefers-reduced-motion@@BT@@ by reducing transition durations.',
        '',
        '## Files',
        '',
        '- @@BT@@tokens.json@@BT@@ - structured tokens (colours, themes, typography, spacing, radius, shadow, motion, breakpoints, components).',
        '- @@BT@@tokens.css@@BT@@ - CSS custom properties and starter component classes.',
        '- @@BT@@preview.html@@BT@@ - self-contained visual reference (no external scripts or fonts).',
        '- @@BT@@README.md@@BT@@ - this guide.',
        '- @@BT@@assets/@@BT@@ - fonts and images (add your own files).',
        '',
        'Generated by Nimbus design-systems scaffold.',
    ]
    return '\\n'.join(lines) + '\\n'


def preview_html(tokens):
    name = esc(tokens['name'])
    c = tokens['color']
    swatches = []
    for family in ('brand', 'accent', 'neutral'):
        cells = []
        for shade in (50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950):
            cells.append('<div class="sw"><span class="sw-chip" style="background:%s"></span><span class="sw-label">%s</span></div>' % (c[family][str(shade)], shade))
        swatches.append('<div class="row"><div class="row-title">%s</div><div class="swatches">%s</div></div>' % (family, ''.join(cells)))
    theme_blocks = []
    for theme_name in ('light', 'dark'):
        th = c['themes'][theme_name]
        theme_blocks.append(
            '<section class="theme" data-theme="%s" aria-label="%s theme preview">' % (theme_name, theme_name) +
            '<div class="theme-head"><h2>%s theme</h2><span class="ds-badge">%s</span></div>' % (theme_name.title(), theme_name) +
            '<div class="grid">' +
            '<div class="ds-card"><h3>Card title</h3><p class="body-text">Body copy on surface with muted caption below.</p><p class="muted">Updated 5 minutes ago</p><div class="actions"><button class="ds-button" type="button">Primary action</button><button class="ds-button ds-button--secondary" type="button">Secondary</button><button class="ds-button ds-button--ghost" type="button">Ghost</button></div></div>' +
            '<div class="ds-card"><h3>Form</h3><label class="label" for="ds-email-%s">Email address</label><input class="ds-input" id="ds-email-%s" type="email" placeholder="name@example.com"><div class="chips"><span class="ds-badge">Active</span><span class="ds-badge" style="background:var(--ds-color-primary-soft);color:var(--ds-color-primary)">Beta</span></div></div>' % (theme_name, theme_name) +
            '</div>' +
            '<div class="tokens-strip">' +
            ''.join('<div class="tok"><span class="tok-chip" style="background:%s"></span><code>--ds-color-%s</code></div>' % (th[k], re.sub(r'([A-Z])', lambda m: '-' + m.group(1).lower(), k)) for k in ('bg', 'surface', 'border', 'text', 'textMuted', 'primary', 'accent', 'success', 'warning', 'danger')) +
            '</div></section>')
    scale_rows = []
    for label, style in (('Display', 'font-size:var(--ds-font-size-4xl);font-weight:700;line-height:1.05;letter-spacing:var(--ds-letter-spacing-tight)'),
                         ('Heading 1', 'font-size:var(--ds-font-size-3xl);font-weight:700;line-height:1.15'),
                         ('Heading 2', 'font-size:var(--ds-font-size-2xl);font-weight:600;line-height:1.2'),
                         ('Body', 'font-size:var(--ds-font-size-md);line-height:1.5'),
                         ('Caption', 'font-size:var(--ds-font-size-xs);font-weight:500;letter-spacing:var(--ds-letter-spacing-wide);text-transform:uppercase')):
        scale_rows.append('<p style="%s">%s — The quick brown fox jumps over the lazy dog.</p>' % (style, label))
    space_bars = ''.join('<div class="space-item"><span class="space-bar" style="width:var(--ds-space-%s)"></span><code>space-%s</code></div>' % (k, k) for k in ('1', '2', '3', '4', '6', '8', '10'))
    radius_boxes = ''.join('<div class="radius-item"><div class="radius-box" style="border-radius:var(--ds-radius-%s)"></div><code>%s</code></div>' % (k, k) for k in ('sm', 'md', 'lg', 'xl', 'full'))
    shadow_boxes = ''.join('<div class="shadow-item"><div class="shadow-box" style="box-shadow:var(--ds-shadow-%s)"></div><code>%s</code></div>' % (k, k) for k in ('sm', 'md', 'lg'))
    css = '''
* { box-sizing: border-box; }
body { margin: 0; padding: 32px; background: var(--ds-color-surface); color: var(--ds-color-text); font-family: var(--ds-font-body); font-size: var(--ds-font-size-md); line-height: 1.5; }
h1, h2, h3 { font-family: var(--ds-font-heading); margin: 0 0 12px; }
h1 { font-size: var(--ds-font-size-3xl); }
h2 { font-size: var(--ds-font-size-xl); }
h3 { font-size: var(--ds-font-size-lg); }
p { margin: 0 0 12px; }
code { font-family: var(--ds-font-mono); font-size: 12px; color: var(--ds-color-text-muted); }
.page-head { margin-bottom: 24px; }
.page-head p { color: var(--ds-color-text-muted); max-width: 720px; }
.panel { background: var(--ds-color-bg); border: 1px solid var(--ds-color-border); border-radius: var(--ds-radius-lg); padding: 24px; margin-bottom: 24px; box-shadow: var(--ds-shadow-sm); }
.row { margin-bottom: 16px; }
.row-title { font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--ds-color-text-muted); margin-bottom: 8px; }
.swatches { display: grid; grid-template-columns: repeat(11, minmax(0, 1fr)); gap: 6px; }
.sw { display: flex; flex-direction: column; gap: 4px; }
.sw-chip { display: block; height: 36px; border-radius: var(--ds-radius-sm); border: 1px solid var(--ds-color-border); }
.sw-label { font-size: 11px; color: var(--ds-color-text-muted); }
.theme { padding: 24px; border-radius: var(--ds-radius-lg); background: var(--ds-color-bg); color: var(--ds-color-text); border: 1px solid var(--ds-color-border); margin-bottom: 20px; }
.theme-head { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.theme-head h2 { margin: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; margin-bottom: 16px; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
.chips { display: flex; gap: 8px; margin-top: 12px; }
.label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
.body-text { margin-bottom: 4px; }
.muted { color: var(--ds-color-text-muted); font-size: 13px; }
.tokens-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; }
.tok { display: flex; align-items: center; gap: 6px; }
.tok-chip { width: 20px; height: 20px; border-radius: var(--ds-radius-xs); border: 1px solid var(--ds-color-border); flex: none; }
.type-scale p { margin: 0 0 10px; }
.space-item, .radius-item, .shadow-item { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.space-bar { display: inline-block; height: 12px; background: var(--ds-color-primary); border-radius: 3px; min-width: 2px; }
.radius-box { width: 64px; height: 40px; background: var(--ds-color-primary-soft); border: 1px solid var(--ds-color-primary); }
.shadow-box { width: 64px; height: 40px; background: var(--ds-color-surface); border-radius: var(--ds-radius-md); }
.footer-note { color: var(--ds-color-text-muted); font-size: 12px; margin-top: 24px; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
'''
    html = ('<!doctype html>\\n<html lang="en">\\n<head>\\n<meta charset="utf-8">\\n<meta name="viewport" content="width=device-width, initial-scale=1">\\n'
            '<title>%s - design system preview</title>\\n<link rel="stylesheet" href="tokens.css">\\n<style>%s</style>\\n</head>\\n<body>\\n' % (name, css) +
            '<header class="page-head"><h1>%s</h1><p>%s</p></header>\\n' % (name, esc(tokens['description'])) +
            '<section class="panel" aria-label="Colour scales"><h2>Colour scales</h2>' + ''.join(swatches) + '</section>\\n' +
            '<section class="panel" aria-label="Theme previews"><h2>Components in both themes</h2>' + ''.join(theme_blocks) + '</section>\\n' +
            '<section class="panel type-scale" aria-label="Typography"><h2>Typography</h2>' + ''.join(scale_rows) + '</section>\\n' +
            '<section class="panel" aria-label="Spacing"><h2>Spacing scale</h2>' + space_bars + '</section>\\n' +
            '<section class="panel" aria-label="Radii"><h2>Radii</h2>' + radius_boxes + '</section>\\n' +
            '<section class="panel" aria-label="Shadows"><h2>Shadows</h2>' + shadow_boxes + '</section>\\n' +
            '<p class="footer-note">Self-contained preview: no external fonts, scripts or images. Edit tokens.json and rerun scaffold.py validate.</p>\\n</body>\\n</html>\\n')
    return html


ASSETS_README = '''# Assets

Place brand fonts and images here so the design system stays self-contained.

- fonts/: .woff2, .woff, .ttf or .otf files. Declare them in tokens.css with @font-face using relative URLs (url("assets/fonts/Name.woff2")) and add the family to --ds-font-heading / --ds-font-body.
- images/: SVG, PNG, WebP logos, icons and illustrations.

Do not link to external CDNs; Nimbus copies this folder when it is added under Settings -> Design systems.
'''

# ---------------------------------------------------------------- create / validate

def write_file(path, content):
    parent = os.path.dirname(path)
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write(content)


def cmd_create(args):
    opts = {
        'name': args.name, 'description': args.description, 'primary': args.primary, 'accent': args.accent,
        'neutral': args.neutral, 'headingFont': args.heading_font, 'bodyFont': args.body_font,
        'baseRadius': args.radius,
    }
    if args.spec:
        spec = json.loads(open(args.spec, 'r', encoding='utf-8').read())
        for k in list(opts.keys()):
            if opts.get(k) is None and spec.get(k) is not None:
                opts[k] = spec[k]
    if not opts.get('name'):
        print('error: --name is required (or "name" in --spec)', file=sys.stderr)
        return 1
    opts.setdefault('primary', '#2563EB')
    opts.setdefault('accent', '#F59E0B')
    opts.setdefault('neutral', '#64748B')
    opts.setdefault('headingFont', 'Inter')
    opts.setdefault('bodyFont', 'Inter')
    opts.setdefault('baseRadius', 10)
    if opts.get('primary') is None:
        opts['primary'] = '#2563EB'
    if opts.get('accent') is None:
        opts['accent'] = '#F59E0B'
    if opts.get('neutral') is None:
        opts['neutral'] = '#64748B'
    if opts.get('headingFont') is None:
        opts['headingFont'] = 'Inter'
    if opts.get('bodyFont') is None:
        opts['bodyFont'] = 'Inter'
    if opts.get('baseRadius') is None:
        opts['baseRadius'] = 10
    out = args.directory
    if os.path.isdir(out) and os.listdir(out) and not args.force:
        print('error: %s already exists and is not empty (pass --force to overwrite generated files)' % out, file=sys.stderr)
        return 1
    if os.path.exists(out) and not os.path.isdir(out):
        print('error: %s exists and is not a directory' % out, file=sys.stderr)
        return 1
    try:
        tokens = build_tokens(opts)
    except ValueError as e:
        print('error: %s' % e, file=sys.stderr)
        return 1
    os.makedirs(out, exist_ok=True)
    write_file(os.path.join(out, 'tokens.json'), json.dumps(tokens, indent=2, ensure_ascii=False) + '\\n')
    write_file(os.path.join(out, 'tokens.css'), tokens_css(tokens))
    write_file(os.path.join(out, 'README.md'), readme_md(tokens).replace('@@BT@@', BT))
    write_file(os.path.join(out, 'preview.html'), preview_html(tokens))
    write_file(os.path.join(out, 'assets', 'README.md'), ASSETS_README)
    print('Created design system "%s" in %s' % (tokens['name'], out))
    print('Files: tokens.json, tokens.css, README.md, preview.html, assets/README.md')
    print('Next: python3 scaffold.py validate "%s", then open preview.html or add the folder under Settings -> Design systems.' % out)
    return 0


def validate_dir(directory):
    errors = []
    warnings = []
    ratios = []
    tokens = None
    tokens_path = os.path.join(directory, 'tokens.json')
    if not os.path.isfile(tokens_path):
        errors.append('tokens.json is missing')
    else:
        try:
            tokens = json.loads(open(tokens_path, 'r', encoding='utf-8').read())
        except Exception as e:
            errors.append('tokens.json is not valid JSON: %s' % e)
    if tokens is not None and isinstance(tokens, dict):
        if not str(tokens.get('name', '')).strip():
            errors.append('tokens.json: "name" is required')
        color = tokens.get('color') if isinstance(tokens.get('color'), dict) else {}
        for family in ('brand', 'accent', 'neutral'):
            scale = color.get(family)
            if not isinstance(scale, dict):
                errors.append('tokens.json: color.%s scale is missing' % family)
                continue
            for shade in SHADES:
                v = scale.get(str(shade))
                if not isinstance(v, str) or not re.match(r'^#[0-9A-Fa-f]{6}$', v):
                    errors.append('tokens.json: color.%s.%s must be a #RRGGBB hex colour' % (family, shade))
        themes = color.get('themes') if isinstance(color.get('themes'), dict) else {}
        for theme_name in ('light', 'dark'):
            th = themes.get(theme_name)
            if not isinstance(th, dict):
                errors.append('tokens.json: color.themes.%s is missing' % theme_name)
                continue
            for key in THEME_KEYS:
                v = th.get(key)
                if not isinstance(v, str) or not re.match(r'^#[0-9A-Fa-f]{6}$', v):
                    errors.append('tokens.json: color.themes.%s.%s must be a #RRGGBB hex colour' % (theme_name, key))
            for fg, bg in CONTRAST_PAIRS:
                if isinstance(th.get(fg), str) and isinstance(th.get(bg), str):
                    try:
                        ratio = contrast_ratio(th[fg], th[bg])
                    except Exception:
                        continue
                    ratios.append({'theme': theme_name, 'pair': '%s on %s' % (fg, bg), 'ratio': round(ratio, 2)})
                    if ratio < 4.5:
                        errors.append('WCAG AA contrast failure in %s theme: %s on %s is %.2f:1 (need >= 4.5:1)' % (theme_name, fg, bg, ratio))
                    elif ratio < 5.0:
                        warnings.append('low contrast margin in %s theme: %s on %s is %.2f:1' % (theme_name, fg, bg, ratio))
            # primary text used as link/label on backgrounds must also be readable
            for fg, bg in (('primary', 'bg'), ('primary', 'surface'), ('accent', 'bg')):
                if isinstance(th.get(fg), str) and isinstance(th.get(bg), str):
                    ratio = contrast_ratio(th[fg], th[bg])
                    ratios.append({'theme': theme_name, 'pair': '%s on %s' % (fg, bg), 'ratio': round(ratio, 2)})
                    if ratio < 4.5:
                        warnings.append('%s theme: %s on %s is %.2f:1 (below 4.5:1; avoid using it for small body text)' % (theme_name, fg, bg, ratio))
        for section in ('typography', 'space', 'radius', 'shadow', 'motion', 'breakpoints', 'components'):
            if not isinstance(tokens.get(section), dict):
                errors.append('tokens.json: "%s" section is missing' % section)
        typo = tokens.get('typography') if isinstance(tokens.get('typography'), dict) else {}
        for key in ('fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'textStyles'):
            if not isinstance(typo.get(key), dict):
                errors.append('tokens.json: typography.%s is missing' % key)
        if isinstance(typo.get('textStyles'), dict):
            for sname, style in typo['textStyles'].items():
                if not isinstance(style, dict):
                    errors.append('tokens.json: typography.textStyles.%s must be an object' % sname)
                    continue
                if isinstance(typo.get('fontFamily'), dict) and style.get('fontFamily') and style['fontFamily'] not in typo['fontFamily']:
                    errors.append('tokens.json: textStyles.%s references unknown fontFamily %r' % (sname, style['fontFamily']))
                if isinstance(typo.get('fontSize'), dict) and style.get('fontSize') and style['fontSize'] not in typo['fontSize']:
                    errors.append('tokens.json: textStyles.%s references unknown fontSize %r' % (sname, style['fontSize']))
    elif tokens is not None:
        errors.append('tokens.json must contain a JSON object')

    css_path = os.path.join(directory, 'tokens.css')
    if not os.path.isfile(css_path):
        errors.append('tokens.css is missing')
    else:
        css = open(css_path, 'r', encoding='utf-8').read()
        defined = set(re.findall(r'(--ds-[a-z0-9-]+)\\s*:', css))
        used = set(re.findall(r'var\\((--ds-[a-z0-9-]+)', css))
        missing = sorted(used - defined)
        if missing:
            errors.append('tokens.css references undefined variables: ' + ', '.join(missing[:12]))
        for needed in ('--ds-color-brand-500', '--ds-color-primary', '--ds-color-on-primary', '--ds-space-4', '--ds-radius-md', '--ds-font-body'):
            if needed not in defined:
                errors.append('tokens.css is missing %s' % needed)
        if '[data-theme="dark"]' not in css:
            errors.append('tokens.css needs a [data-theme="dark"] block for dark theme overrides')
        if tokens is not None:
            try:
                for family in ('brand', 'accent', 'neutral'):
                    val = tokens['color'][family]['500']
                    if val.lower() not in css.lower():
                        warnings.append('tokens.css does not contain %s 500 (%s)' % (family, val))
            except Exception:
                pass
        if 'url(' in css and re.search(r'url\\(\\s*["\\']?https?://', css):
            errors.append('tokens.css loads external resources (http/https URLs are not allowed)')

    readme_path = os.path.join(directory, 'README.md')
    if not os.path.isfile(readme_path):
        errors.append('README.md is missing')
    else:
        text = open(readme_path, 'r', encoding='utf-8').read()
        if not text.lstrip().startswith('# '):
            errors.append('README.md should start with a "# Name" heading')
        if len(text.strip()) < 120:
            warnings.append('README.md is very short; describe colours, type, spacing and component usage')

    preview_path = os.path.join(directory, 'preview.html')
    if not os.path.isfile(preview_path):
        errors.append('preview.html is missing')
    else:
        html = open(preview_path, 'r', encoding='utf-8').read()
        if 'tokens.css' not in html:
            errors.append('preview.html should link to tokens.css')
        if re.search(r'(?:src|href)\\s*=\\s*["\\']\\s*(?:https?:)?//', html, re.I):
            errors.append('preview.html references an external resource (use local files only)')
        if re.search(r'url\\(\\s*["\\']?(?:https?:)?//', html, re.I):
            errors.append('preview.html loads a remote URL in CSS')
        if '<script' in html.lower():
            warnings.append('preview.html contains a <script> tag; CSP in some viewers blocks inline scripts')
    assets = os.path.join(directory, 'assets')
    if not os.path.isdir(assets):
        warnings.append('assets/ folder is missing (optional, for fonts and images)')
    return errors, warnings, ratios


def cmd_validate(args):
    errors, warnings, ratios = validate_dir(args.directory)
    if args.json:
        print(json.dumps({'ok': not errors, 'errors': errors, 'warnings': warnings, 'contrast': ratios}, indent=2))
        return 1 if errors else 0
    for r in ratios:
        if r['pair'] in ('text on bg', 'textMuted on bg', 'onPrimary on primary', 'onAccent on accent'):
            print('contrast %-5s %-24s %.2f:1' % (r['theme'], r['pair'], r['ratio']))
    for w in warnings:
        print('warning: ' + w)
    for e in errors:
        print('error: ' + e, file=sys.stderr)
    if errors:
        print('INVALID: %d error(s), %d warning(s)' % (len(errors), len(warnings)))
        return 1
    print('OK: design system in %s is valid (%d warning(s))' % (args.directory, len(warnings)))
    return 0


def cmd_contrast(args):
    a = hex6(args.a, None)
    b = hex6(args.b, None)
    ratio = contrast_ratio(a, b)
    verdict = 'AA pass' if ratio >= 4.5 else ('AA large text only' if ratio >= 3.0 else 'fail')
    print('%s on %s: %.2f:1 (%s)' % (a, b, ratio, verdict))
    return 0 if ratio >= 4.5 else 1


BT = chr(96)


def build_parser():
    p = argparse.ArgumentParser(prog='scaffold.py', description='Scaffold and validate a design-system folder (tokens.json, tokens.css, README.md, preview.html).')
    sub = p.add_subparsers(dest='cmd')

    c = sub.add_parser('create', help='create a design-system folder')
    c.add_argument('directory')
    c.add_argument('--name', help='design system / brand name')
    c.add_argument('--description')
    c.add_argument('--primary', help='primary brand colour (#RGB or #RRGGBB)')
    c.add_argument('--accent', help='secondary accent colour')
    c.add_argument('--neutral', help='neutral base colour (default #64748B)')
    c.add_argument('--heading-font', help='heading font family name (default Inter)')
    c.add_argument('--body-font', help='body font family name (default Inter)')
    c.add_argument('--radius', type=int, help='base corner radius in px (default 10)')
    c.add_argument('--spec', help='JSON file with any of: name, description, primary, accent, neutral, headingFont, bodyFont, baseRadius')
    c.add_argument('--force', action='store_true', help='overwrite generated files in a non-empty directory')
    c.set_defaults(func=cmd_create)

    v = sub.add_parser('validate', help='validate tokens.json, tokens.css, README.md, preview.html and WCAG contrast')
    v.add_argument('directory')
    v.add_argument('--json', action='store_true')
    v.set_defaults(func=cmd_validate)

    ct = sub.add_parser('contrast', help='compute the WCAG contrast ratio of two colours')
    ct.add_argument('a')
    ct.add_argument('b')
    ct.set_defaults(func=cmd_contrast)
    return p


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, 'func', None):
        parser.print_help()
        return 1
    try:
        return args.func(args)
    except BrokenPipeError:
        return 0
    except (ValueError, OSError, json.JSONDecodeError) as e:
        print('error: %s' % e, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
`
      },
      {
        path: "reference/design-system-spec.md",
        content: `# Design system folder reference

A design system in Nimbus is a folder copied into the app's library and optionally set as the default. The assistant reads \`tokens.json\` (first 4-5 KB) and the README description, so keep tokens compact, meaningful and near the top of the file.

## Folder layout

\`\`\`text
my-brand/
  README.md          overview, colour tables, type, usage, accessibility notes, import steps
  tokens.json        machine-readable tokens (source of truth)
  tokens.css         CSS custom properties + starter component classes
  preview.html       self-contained visual reference (links tokens.css only)
  assets/
    README.md        where fonts/images go
    fonts/…          .woff2/.woff/.ttf/.otf
    images/…         SVG/PNG/WebP logos and illustrations
\`\`\`

Nimbus's importer copies only known extensions (\`md txt json css js ts tsx jsx html svg png jpg jpeg gif webp avif ico woff woff2 ttf otf mp3 ogg wav mp4 webm pdf wasm\`) up to 1,024 files / 256 MB (20 MB per file), and skips dotfiles and \`node_modules\`. Reference assets by relative paths so the folder stays portable.

## tokens.json shape

\`\`\`json
{
  "name": "Acme",
  "description": "One-line brand summary.",
  "version": "1.0.0",
  "color": {
    "brand":   { "50": "#…", "100": "#…", "…": "…", "950": "#…" },
    "accent":  { "50": "#…", "…": "…" },
    "neutral": { "50": "#…", "…": "…" },
    "semantic": { "success": "#15803D", "warning": "#B45309", "danger": "#B91C1C", "info": "#0369A1" },
    "themes": {
      "light": { "bg": "#FFFFFF", "surface": "#F8FAFC", "border": "#E2E8F0", "text": "#0F172A", "textMuted": "#475569",
                 "primary": "#2563EB", "onPrimary": "#FFFFFF", "primaryHover": "#1D4ED8", "primarySoft": "#EFF6FF",
                 "accent": "#D97706", "onAccent": "#FFFFFF", "success": "#15803D", "warning": "#B45309", "danger": "#B91C1C", "info": "#0369A1" },
      "dark":  { "bg": "#…", "surface": "#…", "border": "#…", "text": "#…", "textMuted": "#…",
                 "primary": "#…", "onPrimary": "#…", "primaryHover": "#…", "primarySoft": "#…",
                 "accent": "#…", "onAccent": "#…", "success": "#…", "warning": "#…", "danger": "#…", "info": "#…" }
    }
  },
  "typography": {
    "fontFamily": { "heading": "\\"Inter\\", system-ui, sans-serif", "body": "…", "mono": "ui-monospace, …" },
    "fontSize": { "xs": "12px", "sm": "14px", "md": "16px", "lg": "18px", "xl": "22px", "2xl": "28px", "3xl": "36px", "4xl": "48px" },
    "fontWeight": { "regular": 400, "medium": 500, "semibold": 600, "bold": 700 },
    "lineHeight": { "tight": 1.2, "snug": 1.35, "normal": 1.5, "relaxed": 1.7 },
    "letterSpacing": { "tight": "-0.02em", "normal": "0", "wide": "0.04em" },
    "textStyles": {
      "display": { "fontFamily": "heading", "fontSize": "4xl", "fontWeight": 700, "lineHeight": 1.05, "letterSpacing": "tight" },
      "h1": { "fontFamily": "heading", "fontSize": "3xl", "fontWeight": 700, "lineHeight": 1.15 },
      "body": { "fontFamily": "body", "fontSize": "md", "fontWeight": 400, "lineHeight": 1.5 },
      "caption": { "fontFamily": "body", "fontSize": "xs", "fontWeight": 500, "lineHeight": 1.35, "letterSpacing": "wide" }
    }
  },
  "space": { "0": "0", "1": "4px", "2": "8px", "3": "12px", "4": "16px", "5": "20px", "6": "24px", "7": "32px", "8": "40px", "9": "48px", "10": "64px" },
  "radius": { "none": "0", "xs": "4px", "sm": "6px", "md": "10px", "lg": "16px", "xl": "22px", "full": "9999px" },
  "shadow": { "sm": "…", "md": "…", "lg": "…", "focus": "0 0 0 3px rgba(37, 99, 235, 0.35)" },
  "motion": { "duration": { "fast": "120ms", "normal": "200ms", "slow": "320ms" }, "easing": { "standard": "cubic-bezier(0.2, 0, 0, 1)", "emphasized": "…", "exit": "…" } },
  "breakpoints": { "sm": "640px", "md": "768px", "lg": "1024px", "xl": "1280px", "2xl": "1536px" },
  "components": {
    "button": { "radius": "md", "paddingX": "4", "paddingY": "2", "fontWeight": 600, "fontSize": "sm" },
    "card": { "radius": "lg", "padding": "6", "background": "surface", "border": "border", "shadow": "sm" }
  }
}
\`\`\`

Rules that keep tokens usable by both people and models:

- Reference other tokens by name (scale step or token key) instead of repeating raw values: \`fontSize: "md"\`, \`fontFamily: "heading"\`, \`radius: "lg"\`, \`background: "surface"\`.
- Keep the palette small: one brand scale, one accent scale, one neutral scale, plus four semantic status colours. Avoid near-duplicate greys.
- Name colours by role in themes (\`bg\`, \`surface\`, \`border\`, \`text\`, \`textMuted\`, \`primary\`, \`onPrimary\`, \`accent\`, \`onAccent\`) so switching \`data-theme\` restyles components without code changes.
- Use px/rem strings for sizes and unitless numbers for weights and line heights.
- Keep \`tokens.json\` under about 12 KB; the assistant only sees the first 5 KB in its default-design-system context.

## CSS mapping (tokens.css)

Colour scales become \`--ds-color-brand-500\` etc.; semantic roles become \`--ds-color-primary\`, \`--ds-color-on-primary\`, \`--ds-color-text-muted\` (camelCase → kebab-case); typography becomes \`--ds-font-heading\`, \`--ds-font-size-md\`, \`--ds-font-weight-semibold\`, \`--ds-line-height-normal\`, \`--ds-letter-spacing-wide\`; spacing/radius/shadow/motion become \`--ds-space-4\`, \`--ds-radius-md\`, \`--ds-shadow-sm\`, \`--ds-duration-fast\`, \`--ds-ease-standard\`.

Theme switching:

\`\`\`css
:root, [data-theme="light"] { --ds-color-bg: #FFFFFF; --ds-color-text: #0F172A; /* … */ }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { --ds-color-bg: #101418; /* … */ }
}
[data-theme="dark"] { --ds-color-bg: #101418; /* … */ }
\`\`\`

Put static scales and type tokens on \`:root\`; put only theme-dependent semantic roles in the theme blocks. Component classes (\`.ds-button\`, \`.ds-input\`, \`.ds-card\`, \`.ds-badge\`) should use \`var(--ds-…)\` exclusively so a token edit restyles everything.

## Colour and accessibility

- Generate tints/shades by mixing the base colour toward white (steps 50-400) and black (600-950) while keeping 500 as the exact base. This preserves hue and gives predictable contrast.
- WCAG 2.1 AA: 4.5:1 for normal text, 3:1 for large text (>= 24 px or >= 18.66 px bold) and UI component boundaries. Check text on bg, text on surface, muted text on both, and label text on primary/accent fills. \`scaffold.py validate\` computes these and fails when a required pair drops below 4.5:1.
- Pick \`onPrimary\`/\`onAccent\` as whichever of white or near-black has higher contrast against the fill; do not assume white text works on yellow/lime/light-blue accents.
- Do not encode status by colour alone: pair semantic colours with text labels or icons.
- Keep focus rings visible in both themes (\`--ds-shadow-focus\` or accent outline) and honour \`prefers-reduced-motion\`.

## Scaffold helper

\`scripts/scaffold.py\` (Python standard library only):

\`\`\`bash
# create a folder from a colour brief
python3 scripts/scaffold.py create ./acme-brand --name "Acme" --primary "#2563EB" --accent "#F59E0B" --neutral "#64748B" \\
  --heading-font "Inter" --body-font "Inter" --radius 10

# or keep options in a JSON brief
python3 scripts/scaffold.py create ./acme-brand --spec brief.json

# validate tokens, CSS variables, README, preview and contrast
python3 scripts/scaffold.py validate ./acme-brand

# quick contrast check between two colours (exit 0 when >= 4.5:1)
python3 scripts/scaffold.py contrast "#2563EB" "#FFFFFF"
\`\`\`

The generator produces brand/accent/neutral 11-step scales, light and dark theme roles, typography scale and text styles, spacing, radii, shadows, motion, breakpoints, component recipes, README tables, and a self-contained \`preview.html\` (no scripts, no external URLs) that shows both themes via \`data-theme\` wrappers. It refuses to overwrite a non-empty folder unless \`--force\` is passed.

## Editing an existing design system

1. Run \`validate\` first to see errors and contrast failures.
2. Edit \`tokens.json\` as the source of truth, then mirror changes in \`tokens.css\`, \`README.md\` and \`preview.html\` together. Keep names consistent.
3. If replacing colours, regenerate derived scales (50-950) rather than patching single shades; update \`onPrimary\`/\`onAccent\` after changing fills.
4. Add fonts under \`assets/fonts/\` and \`@font-face\` rules in tokens.css with relative URLs; never rely on external CDNs (previews may run offline and CSP blocks remote loads).
5. Re-run \`validate\` and open \`preview.html\` (or a QuickLook thumbnail) to check both themes visually.

## Validation checklist

- [ ] \`tokens.json\` parses; \`name\` present; brand/accent/neutral scales complete (50-950, hex); light and dark themes define all semantic roles.
- [ ] Contrast: text/surface pairs >= 4.5:1; onPrimary/primary and onAccent/accent >= 4.5:1; no warnings left unexplained.
- [ ] \`tokens.css\` defines every \`--ds-*\` variable it references, has both light and dark theme blocks, and loads no remote resources.
- [ ] \`README.md\` starts with \`# Name\` and explains colour, type, spacing and component usage; import steps mention Settings → Design systems.
- [ ] \`preview.html\` links only \`tokens.css\`, has no scripts or remote assets, and renders both themes.
- [ ] \`assets/\` holds any referenced fonts/images; no broken relative paths.
`
      },
    ]
  },
]

/**
 * Bodies written by the first (tiny) built-in seed version. A folder whose SKILL.md still matches one of
 * these verbatim has never been edited by the user and is safe to replace with the richer seed above.
 * Any other existing folder without a seed marker is treated as user content and left untouched.
 */
const LEGACY_SEED_BODIES: Record<string, string> = {
  "office-documents": "# Word documents\n- Read a .docx by unzipping word/document.xml and extracting w:t text; write deliverables by producing a valid OOXML zip (document.xml, styles.xml, [Content_Types].xml, rels).\n- Prefer a clean, readable structure: Title, headings, short paragraphs, tables where tabular data is requested.\n- Verify the zip opens and XML is well-formed before reporting done.",
  "spreadsheets": "# Spreadsheets\n- Build .xlsx as an OOXML zip (xl/workbook.xml, worksheets/sheetN.xml, sharedStrings.xml or inline strings, styles.xml) or use Python openpyxl if available.\n- Keep raw data, calculations and summary on separate sheets; show formulas visibly where useful.\n- Check CSV/TSV inputs for delimiter and quoting issues before importing.",
  "presentations": "# Presentations\n- Build .pptx as OOXML (ppt/presentation.xml, slides/slideN.xml, slideLayouts/Masters, theme, rels) or use python-pptx if installed.\n- One idea per slide; consistent title/body typography; include speaker notes for detail.\n- Use the Artifact Studio slides model first when the deliverable is an in-app deck, then export to .pptx.",
  "pdf": "# PDFs\n- Use Read with pages (e.g. \"1-5,8\") to inspect PDFs; extraction keeps text, not layout.\n- For creation, build self-contained HTML and export via the artifact PDF export or a headless print workflow.\n- For forms/merges/splits, prefer Python pypdf/pdf-lib when available and verify page counts.",
  "design-systems": "# Design systems\n- Create a folder containing README.md, tokens.json and tokens.css with colours, typography, spacing, radii, shadows and font files copied as files.\n- Define themes and text styles clearly; avoid filler content and external CDN links.\n- Tell the user to import the folder under Settings \u2192 Design systems.",
}

/** Resolve a supporting-file path inside a skill folder, refusing absolute paths, empty segments and traversal. */
function safeSeedTarget(baseDir: string, rel: string): string | null {
  const clean = String(rel || '').replace(/\\/g, '/').trim()
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return null
  const parts = clean.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
  const base = path.resolve(baseDir)
  const target = path.resolve(base, clean)
  if (!target.startsWith(base + path.sep)) return null
  return target
}

/** Write one supporting file atomically (temp file + rename) under the skill folder. */
function writeSeedFile(baseDir: string, file: BuiltinSeedFile): void {
  const target = safeSeedTarget(baseDir, file.path)
  if (!target) return
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = target + '.tmp'
  fs.writeFileSync(tmp, file.content, 'utf8')
  fs.renameSync(tmp, target)
  if (file.executable) { try { fs.chmodSync(target, 0o755) } catch { /* non-POSIX or read-only */ } }
}

/** Write supporting files first, then SKILL.md, then the seed marker. Throws on IO errors. */
function writeSkillSeed(dir: string, seed: BuiltinSkillSeed): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const file of seed.files) writeSeedFile(dir, file)
  const skillFile = path.join(dir, 'SKILL.md')
  const tmp = skillFile + '.tmp'
  fs.writeFileSync(tmp, skillFileContent(seed.name, seed.description, seed.body), 'utf8')
  fs.renameSync(tmp, skillFile)
  try {
    const marker = { version: seed.version, name: seed.name, files: seed.files.map((f) => f.path) }
    fs.writeFileSync(path.join(dir, SEED_MARKER), JSON.stringify(marker, null, 2) + '\n', 'utf8')
  } catch { /* marker is best-effort; rewritten folders are still detected by missing/old marker */ }
}

/** Seed original built-in document skills once into the user skills root. Safe to call on every launch. */
export function ensureBuiltinSkills(root: string): void {
  for (const seed of BUILTIN_SKILLS) {
    try {
      const dir = path.join(root, slugifySkillName(seed.dir || seed.name))
      const skillFile = path.join(dir, 'SKILL.md')
      const markerFile = path.join(dir, SEED_MARKER)
      if (fs.existsSync(skillFile)) {
        let markerVersion = 0
        try {
          const parsed = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as { version?: number }
          markerVersion = Number(parsed.version) || 0
        } catch { /* no marker yet */ }
        if (markerVersion >= seed.version) continue
        let upgradeLegacy = false
        if (markerVersion === 0) {
          try {
            const existing = parseFrontmatter(fs.readFileSync(skillFile, 'utf8'))
            const old = LEGACY_SEED_BODIES[seed.dir]
            upgradeLegacy = !!old && existing.body.trim() === old.trim() && existing.meta.name === seed.name
          } catch { upgradeLegacy = false }
        }
        if (!upgradeLegacy) continue
      }
      writeSkillSeed(dir, seed)
    } catch { /* read-only profile or IO error: best effort */ }
  }
}
