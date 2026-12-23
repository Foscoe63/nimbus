// Small YAML reader for agent and command headers: nested maps, lists, quoted and block strings. Not a full YAML parser.
type Line = { indent: number; text: string }

function scalar(raw: string): unknown {
  const s = raw.trim()
  if (/^"(?:[^"\\]|\\.)*"$/.test(s)) { try { return JSON.parse(s) } catch { return s.slice(1, -1) } }
  if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'")
  const plain = s.replace(/\s+#.*$/, '')
  if (/^\[.*\]$/.test(plain)) return splitFlow(plain.slice(1, -1)).map(scalar)
  if (/^\{.*\}$/.test(plain)) return Object.fromEntries(splitFlow(plain.slice(1, -1)).map((p) => { const [k, v] = pair(p) || [p, '']; return [k, scalar(v)] }))
  if (plain === 'true') return true
  if (plain === 'false') return false
  if (plain === '' || plain === 'null' || plain === '~') return null
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : plain
}

function splitFlow(s: string): string[] {
  const out: string[] = []
  let depth = 0, quote = '', cur = ''
  for (const c of s) {
    if (quote) { if (c === quote) quote = '' } else if (c === '"' || c === "'") quote = c
    else if ('[{'.includes(c)) depth++
    else if (']}'.includes(c)) depth--
    else if (c === ',' && !depth) { out.push(cur); cur = ''; continue }
    cur += c
  }
  return [...out, cur].map((x) => x.trim()).filter(Boolean)
}

function pair(text: string): [string, string] | null {
  const m = /^("(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'#[{-][^:]*?|-[^\s:][^:]*?)\s*:(?:\s+(.*))?$/.exec(text)
  return m ? [String(scalar(m[1]) ?? m[1]), m[2] || ''] : null
}

export function parseYaml(text: string): unknown {
  const lines: Line[] = text.split(/\r?\n/).map((t) => ({ indent: /^ */.exec(t)![0].length, text: t.trim() }))
  let i = 0
  const skip = (): void => { while (i < lines.length && (!lines[i].text || lines[i].text.startsWith('#'))) i++ }
  const value = (rest: string, indent: number): unknown => {
    const block = /^([|>])[-+\d]*$/.exec(rest.trim())
    if (block) {
      const got: string[] = []
      const base = lines[i]?.indent ?? 0
      while (i < lines.length && (!lines[i].text || lines[i].indent > indent)) { got.push(' '.repeat(Math.max(0, lines[i].indent - base)) + lines[i].text); i++ }
      return got.join(block[1] === '|' ? '\n' : ' ').trim()
    }
    if (rest.trim() && !rest.trim().startsWith('#')) {
      // a plain value may continue on more indented lines
      while (i < lines.length && lines[i].text && lines[i].indent > indent && !/^["'[{]/.test(rest)) rest += ' ' + lines[i++].text
      return scalar(rest)
    }
    skip()
    if (i < lines.length && (lines[i].indent > indent || (lines[i].indent === indent && lines[i].text.startsWith('- ')))) return node(lines[i].indent)
    return null
  }
  const node = (indent: number): unknown => {
    if (/^-(\s|$)/.test(lines[i].text)) {
      const list: unknown[] = []
      for (skip(); i < lines.length && lines[i].indent === indent && /^-(\s|$)/.test(lines[i].text); skip()) {
        const rest = lines[i].text.slice(1).trim()
        if (rest && pair(rest)) {
          // "- key: value" starts a map two columns in
          lines[i] = { indent: indent + 2, text: rest }
          list.push(node(indent + 2))
        } else { i++; list.push(value(rest, indent)) }
      }
      return list
    }
    const map: Record<string, unknown> = {}
    for (skip(); i < lines.length && lines[i].indent === indent; skip()) {
      const p = pair(lines[i].text)
      i++
      if (p && p[0] !== '__proto__') map[p[0]] = value(p[1], indent)
    }
    return map
  }
  skip()
  return i < lines.length ? node(lines[i].indent) : null
}

/** Header (as nested data) and body of a Markdown file. */
export function splitHeader(text: string): { meta: Record<string, any>; body: string; header: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text)
  if (!m) return { meta: {}, body: text, header: '' }
  const v = parseYaml(m[1])
  return { meta: v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {}, body: m[2], header: m[1] }
}

/** JSON with comments and trailing commas. */
export function parseJsonc(text: string): any {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') { const from = i++; while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1; out += text.slice(from, i + 1) }
    else if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n' }
    else if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 1 }
    else if (c === ',' && /^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*[}\]]/.test(text.slice(i + 1))) continue
    else out += c
  }
  return JSON.parse(out.replace(/^\uFEFF/, ''))
}
