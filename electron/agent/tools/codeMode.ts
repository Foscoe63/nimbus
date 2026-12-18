import vm from 'vm'
import type { Tool } from '../instance'

export const RunCode: Tool = {
  name: 'RunCode',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => Boolean(inst.ctx.deps.config().codeMode) && Boolean(inst.nestedExec),
  description: () => 'Experimental Code Mode: run a JavaScript snippet that orchestrates other tools through "await tools.call(name, args)". Return a value or print with console.log; the last expression/result is returned. Prefer this for loops, filtering many tool results, or multi-step scripting. It runs with your permissions and no Bash sandbox, so only use with trusted prompts.',
  schema: { type: 'object', properties: { code: { type: 'string', description: 'JavaScript async function body. Use await tools.call("Read", { file_path: "..." }) etc.; return a string/JSONable result.' } }, required: ['code'] },
  async run(inst, input) {
    const code = String(input.code || '')
    if (!code.trim()) return { output: 'code is required', isError: true }
    if (!inst.nestedExec) return { output: 'Code Mode runtime is unavailable in this session.', isError: true }
    const logs: string[] = []
    const tools = {
      call: async (name: string, args?: Record<string, unknown>) => {
        if (typeof name !== 'string' || !name) throw new Error('tools.call(name, args) needs a tool name')
        const r = await inst.nestedExec!(name, args || {})
        return r.isError ? { isError: true, output: r.content } : r.content
      }
    }
    const sandbox = vm.createContext({
      tools,
      console: {
        log: (...a: unknown[]) => logs.push(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')),
        error: (...a: unknown[]) => logs.push(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '))
      },
      JSON, Math, Date, String, Number, Boolean, Array, Object, Map, Set, URL
    })
    try {
      const script = new vm.Script('(async () => { ' + code + ' })()', { filename: 'code-mode.js' })
      const value = await script.runInContext(sandbox, { timeout: 120000 })
      const out = value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value, null, 2))
      return { output: (logs.length ? logs.join('\n') + (out ? '\n' : '') : '') + (out || '(no result)') }
    } catch (e) {
      return { output: 'RunCode failed: ' + (e instanceof Error ? e.message : String(e)) + (logs.length ? '\nLogs:\n' + logs.join('\n') : ''), isError: true }
    }
  }
}
