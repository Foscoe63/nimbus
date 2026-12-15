/** Tiny YAML-frontmatter reader (flat key: value pairs, quoted strings, inline lists). */
export function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta: Record<string, string> = {}
  let key = ''
  for (const raw of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw)
    if (kv) {
      key = kv[1]
      let v = kv[2].trim()
      if (/^(>|\|)[-+]?$/.test(v)) v = ''
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      meta[key] = v
    } else if (key && /^\s+\S/.test(raw)) {
      meta[key] = (meta[key] ? meta[key] + ' ' : '') + raw.trim()
    }
  }
  return { meta, body: m[2] }
}
