import type { Tool } from '../instance'
import { LspManager, fileUri, formatCallHierarchy, formatHover, formatLocations, formatSymbols } from '../lsp'
import { resolvePath, truncateMiddle } from './util'

const OPS = ['goToDefinition', 'findReferences', 'hover', 'documentSymbol', 'workspaceSymbol', 'goToImplementation', 'prepareCallHierarchy', 'incomingCalls', 'outgoingCalls']

let manager: LspManager | null = null
export function lspManager(): LspManager {
  if (!manager) manager = new LspManager()
  return manager
}
export async function disposeLsp(): Promise<void> {
  if (manager) await manager.disposeAll().catch(() => undefined)
}

export const LSP: Tool = {
  name: 'LSP',
  group: 'files',
  readOnly: true,
  parallel: true,
  description: () =>
    'Language-server intelligence for a source file (1-based line/character). Prefer LSP over Grep when you need exact definitions, references, implementations or call hierarchy (avoids false positives from text search); use Grep for broad pattern hunting across many files. Operations: goToDefinition, findReferences, hover, documentSymbol, workspaceSymbol (uses the query field), goToImplementation, prepareCallHierarchy, incomingCalls, outgoingCalls (the last three need a position on a callable; incoming/outgoing reuse your last prepareCallHierarchy at that position). Servers used when installed: typescript-language-server, sourcekit-lsp, gopls, rust-analyzer, pylsp/pyright, clangd.',
  schema: {
    type: 'object',
    properties: {
      operation: { type: 'string', enum: OPS },
      filePath: { type: 'string' },
      line: { type: 'number', description: '1-based line' },
      character: { type: 'number', description: '1-based column' },
      query: { type: 'string', description: 'For workspaceSymbol' }
    },
    required: ['operation', 'filePath', 'line', 'character']
  },
  async run(inst, input) {
    if (inst.sshOverride || inst.ctx.ssh) return { output: 'LSP over SSH is not supported.', isError: true }
    const op = String(input.operation || '')
    if (!OPS.includes(op)) return { output: 'Unknown operation "' + op + '". Valid: ' + OPS.join(', '), isError: true }
    const abs = resolvePath(inst, input.filePath)
    const line1 = Math.max(1, Math.floor(Number(input.line) || 1))
    const char1 = Math.max(1, Math.floor(Number(input.character) || 1))
    const mgr = lspManager()
    let server
    try {
      const r = await mgr.serverFor(abs, inst.cwd)
      if (!r.server) return { output: r.error || 'No language server available.', isError: true }
      server = r.server
    } catch (e) {
      return { output: 'Language server failed to start for ' + abs + ': ' + (e instanceof Error ? e.message : String(e)), isError: true }
    }
    try {
      const uri = await server.ensureOpen(abs)
      const pos = { line: line1 - 1, character: char1 - 1 }
      const td = { textDocument: { uri }, position: pos }
      let out = ''
      switch (op) {
        case 'goToDefinition': out = formatLocations(await server.request('textDocument/definition', td)); break
        case 'goToImplementation': out = formatLocations(await server.request('textDocument/implementation', td)); break
        case 'findReferences': out = formatLocations(await server.request('textDocument/references', { ...td, context: { includeDeclaration: true } })); break
        case 'hover': out = formatHover(await server.request('textDocument/hover', td)); break
        case 'documentSymbol': out = formatSymbols(await server.request('textDocument/documentSymbol', { textDocument: { uri } })); break
        case 'workspaceSymbol': {
          const res = await server.request('workspace/symbol', { query: String(input.query || '') })
          out = Array.isArray(res) && res.length && res[0].location
            ? res.map((s: any) => (s.name || '?') + ' [' + (s.kind ?? '') + ']  ' + formatLocations([s.location])).join('\n')
            : formatSymbols(res)
          break
        }
        case 'prepareCallHierarchy': {
          const items = await server.prepareCallHierarchy(abs, pos.line, pos.character)
          out = items.length ? formatCallHierarchy(items.map((i: any) => ({ from: i })), 'incoming') : '(no call hierarchy item at that position)'
          break
        }
        case 'incomingCalls': out = formatCallHierarchy(await server.callHierarchy('callHierarchy/incomingCalls', abs, pos.line, pos.character), 'incoming'); break
        case 'outgoingCalls': out = formatCallHierarchy(await server.callHierarchy('callHierarchy/outgoingCalls', abs, pos.line, pos.character), 'outgoing'); break
      }
      void fileUri
      return { output: truncateMiddle(out || '(no results)') }
    } catch (e) {
      return { output: 'LSP ' + op + ' failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
    }
  }
}
