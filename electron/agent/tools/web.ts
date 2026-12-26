import type { Tool } from '../instance'
import { sideShot } from '../sideModel'
import { siteAllowed } from '../permissions'
import { errText, truncateMiddle } from './util'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_PAGE_CHARS = 100_000

function decodeEntities(s: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©' }
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return named[e] ?? m
  })
}

/** Readable text from HTML: drops scripts/styles/nav chrome, keeps headings/links/list structure. */
export function htmlToText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  let h = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header form)[\s\S]*?<\/\1>/gi, '')
  const main = /<(main|article)[^>]*>([\s\S]*)<\/\1>/i.exec(h)
  if (main && main[2].length > 500) h = main[2]
  h = h
    .replace(/<a\s[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, t: string) => {
      const label = t.replace(/<[^>]+>/g, '').trim()
      return label ? '[' + label + '](' + href + ')' : ''
    })
    .replace(/<h([1-6])[^>]*>/gi, (_m, n: string) => '\n\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/ul|\/ol|\/table|\/pre|\/section)[^>]*>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
  h = decodeEntities(h).replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return (title ? '# ' + decodeEntities(title[1]).trim() + '\n\n' : '') + h
}

export async function fetchReadable(url: string, signal: AbortSignal): Promise<{ text: string; contentType: string; status: number; finalUrl: string }> {
  const ac = new AbortController()
  const onAbort = (): void => ac.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => ac.abort(), 25000)
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Nimbus/1.0', accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' }
    })
    const contentType = res.headers.get('content-type') || ''
    if (/^(image|video|audio)\//.test(contentType) || /pdf|zip|octet-stream/.test(contentType)) {
      return { text: '[' + contentType + ' content is not text and was not downloaded]', contentType, status: res.status, finalUrl: res.url }
    }
    const reader = res.body ? res.body.getReader() : null
    const chunks: Buffer[] = []
    let size = 0
    if (reader) {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        chunks.push(Buffer.from(value))
        size += value.length
        if (size > MAX_BYTES) { try { await reader.cancel() } catch { /* ignore */ } break }
      }
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    const text = /html|xml/.test(contentType) || /^\s*<(!doctype|html)/i.test(raw) ? htmlToText(raw) : raw
    return { text, contentType, status: res.status, finalUrl: res.url }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

export const WebFetch: Tool = {
  name: 'WebFetch',
  group: 'browser',
  readOnly: true,
  parallel: true,
  description: () =>
    'Fetch a web page (http/https), convert it to readable text and answer `prompt` about it. Pages longer than ~100k characters can be paged with offset. Read-only; does not execute scripts or log in. Fails for sites that need JavaScript to render.',
  schema: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      prompt: { type: 'string', description: 'What to extract or answer from the page' },
      offset: { type: 'number', description: 'Character offset for long pages' }
    },
    required: ['url', 'prompt']
  },
  async run(inst, input) {
    const url = String(input.url || '')
    if (!/^https?:\/\//i.test(url)) return { output: 'Only http(s) URLs can be fetched.', isError: true }
    let page
    try { page = await fetchReadable(url, inst.signal) } catch (e) {
      return { output: 'Fetch failed: ' + (inst.signal.aborted ? 'aborted' : errText(e)), isError: true }
    }
    if (page.status >= 400) return { output: 'HTTP ' + page.status + ' from ' + page.finalUrl + '\n' + truncateMiddle(page.text, 1500), isError: true }
    const offset = Math.max(0, Math.floor(Number(input.offset) || 0))
    const slice = page.text.slice(offset, offset + MAX_PAGE_CHARS)
    const more = page.text.length > offset + MAX_PAGE_CHARS ? '\n[page continues: use offset=' + (offset + MAX_PAGE_CHARS) + ']' : ''
    const prompt = String(input.prompt || '').trim()
    if (!prompt) return { output: truncateMiddle(slice) + more }
    try {
      const { text } = await sideShot(
        inst,
        inst.ctx.deps.config().smallModels?.web,
        'You answer questions about a web page. Use only the supplied page content. Be concise and quote sparingly. If the page does not contain the answer, say so.',
        [{ role: 'user', content: 'Page URL: ' + page.finalUrl + '\n\n<page>\n' + slice + '\n</page>\n\nRequest: ' + prompt }]
      )
      return { output: (text.trim() || truncateMiddle(slice)) + more }
    } catch (e) {
      // sub-call failed: fall back to the raw readable text
      return { output: '(Could not summarize with the model: ' + errText(e) + ')\n\n' + truncateMiddle(slice, 200000) + more }
    }
  }
}

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

export function parseDuckDuckGo(html: string): SearchHit[] {
  const hits: SearchHit[] = []
  const re = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && hits.length < 25) {
    let href = decodeEntities(m[1])
    const u = /[?&]uddg=([^&]+)/.exec(href)
    if (u) href = decodeURIComponent(u[1])
    else if (href.startsWith('//')) href = 'https:' + href
    if (!/^https?:/.test(href)) continue
    const strip = (s: string | undefined): string => decodeEntities((s || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    hits.push({ title: strip(m[2]), url: href, snippet: strip(m[3] || m[4]) })
  }
  return hits
}

export const WebSearch: Tool = {
  name: 'WebSearch',
  group: 'browser',
  readOnly: true,
  parallel: true,
  description: () =>
    'Search the web (keyless, best effort via DuckDuckGo) and return titles, URLs and snippets. Use allowed_domains / blocked_domains to restrict results. Follow up with WebFetch to read a result.',
  schema: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      allowed_domains: { type: 'array', items: { type: 'string' } },
      blocked_domains: { type: 'array', items: { type: 'string' } }
    },
    required: ['query']
  },
  async run(inst, input) {
    const query = String(input.query || '').trim()
    if (!query) return { output: 'query is required', isError: true }
    let html = ''
    try {
      const ac = new AbortController()
      const onAbort = (): void => ac.abort()
      inst.signal.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => ac.abort(), 20000)
      try {
        const res = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), {
          signal: ac.signal,
          headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Nimbus/1.0', accept: 'text/html' }
        })
        if (!res.ok) return { output: 'Search service returned HTTP ' + res.status, isError: true }
        html = await res.text()
      } finally {
        clearTimeout(timer)
        inst.signal.removeEventListener('abort', onAbort)
      }
    } catch (e) {
      return { output: 'Web search is unreachable: ' + (inst.signal.aborted ? 'aborted' : errText(e)), isError: true }
    }
    let hits = parseDuckDuckGo(html)
    const allow: string[] = Array.isArray(input.allowed_domains) ? input.allowed_domains : []
    const block: string[] = Array.isArray(input.blocked_domains) ? input.blocked_domains : []
    if (allow.length) hits = hits.filter((h) => siteAllowed(h.url, allow))
    if (block.length) hits = hits.filter((h) => !siteAllowed(h.url, block))
    if (!hits.length) return { output: 'No results for "' + query + '".' }
    return { output: hits.slice(0, 10).map((h, i) => (i + 1) + '. ' + h.title + '\n   ' + h.url + (h.snippet ? '\n   ' + h.snippet : '')).join('\n') }
  }
}
