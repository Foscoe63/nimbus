// Tool-call grouping for transcripts: OpenCode-style one-line summaries
// ("Ran 1 command · Read 2 files", "Edited 7 files") instead of listing
// every call. The full rows render when the group is expanded.
export type ToolKind = 'run' | 'read' | 'edit' | 'other'

const RUN = new Set(['bash', 'shell', 'monitor', 'exec', 'runcommand', 'bashoutput', 'terminal'])
const READ = new Set(['read', 'glob', 'grep', 'ls', 'listdir', 'listmcpresources', 'readmcpresource', 'listskills', 'readartifact', 'listartifacts', 'listagents', 'readnotifications'])
const EDIT = new Set(['write', 'edit', 'multiedit', 'notebookedit'])

export function toolCallKind(name: string): ToolKind {
  const raw = String(name || '').toLowerCase()
  const base = (raw.split('__').pop() || raw).replace(/[^a-z]/g, '')
  if (EDIT.has(base)) return 'edit'
  if (READ.has(base)) return 'read'
  if (RUN.has(base)) return 'run'
  return 'other'
}

export function summarizeToolCalls(calls: Array<{ name: string }>): string {
  let run = 0, read = 0, edit = 0, other = 0
  for (const c of calls) {
    const k = toolCallKind(c.name)
    if (k === 'run') run++
    else if (k === 'read') read++
    else if (k === 'edit') edit++
    else other++
  }
  const parts: string[] = []
  const ran = run + other
  if (ran) parts.push('Ran ' + ran + ' command' + (ran === 1 ? '' : 's'))
  if (read) parts.push('Read ' + read + ' file' + (read === 1 ? '' : 's'))
  if (edit) parts.push('Edited ' + edit + ' file' + (edit === 1 ? '' : 's'))
  return parts.join(' · ') || (calls.length + ' tool call' + (calls.length === 1 ? '' : 's'))
}