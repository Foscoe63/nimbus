// Minimal Server-Sent-Events reader over a fetch Response body. Yields the payload of each `data:` line.
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line || line[0] === ':' || /^(event|id|retry):/.test(line)) continue
        yield line.replace(/^data:\s*/, '')
      }
    }
    const rest = buffer.trim()
    if (rest && rest[0] !== ':' && !/^(event|id|retry):/.test(rest)) yield rest.replace(/^data:\s*/, '')
  } finally {
    try { reader.releaseLock() } catch { /* ignore */ }
  }
}

export function errMessage(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e)
}
