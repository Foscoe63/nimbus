import type { Tool } from '../instance'

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const NOTE = ' Coordinates are screenshot pixels; on non-Retina displays pixels == points.'

export const ComputerClick: Tool = {
  name: 'computer_click',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.ctx.deps.config().computerUse && Boolean(inst.ctx.deps.computer),
  description: () => 'Click at screen coordinates (x, y in screenshot pixels). button: left|right. clicks: number of clicks (default 1). Requires Computer Use to be enabled in Settings and asks for permission.' + NOTE,
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string', enum: ['left', 'right'] }, clicks: { type: 'number' } }, required: ['x', 'y'] },
  async run(inst, input) {
    const d = inst.ctx.deps.computer
    if (!d) return { output: 'computer-use driver unavailable', isError: true }
    await d.click(num(input.x), num(input.y), String(input.button || 'left'), Math.max(1, Math.floor(Number(input.clicks) || 1)))
    return { output: 'Clicked at ' + num(input.x) + ',' + num(input.y) }
  }
}

export const ComputerDrag: Tool = {
  name: 'computer_drag',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.ctx.deps.config().computerUse && Boolean(inst.ctx.deps.computer),
  description: () => 'Drag from (x1,y1) to (x2,y2) in screenshot pixels (press, move, release).' + NOTE,
  schema: { type: 'object', properties: { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' } }, required: ['x1', 'y1', 'x2', 'y2'] },
  async run(inst, input) {
    await inst.ctx.deps.computer?.drag(num(input.x1), num(input.y1), num(input.x2), num(input.y2))
    return { output: 'Dragged ' + num(input.x1) + ',' + num(input.y1) + ' -> ' + num(input.x2) + ',' + num(input.y2) }
  }
}

export const ComputerType: Tool = {
  name: 'computer_type',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.ctx.deps.config().computerUse && Boolean(inst.ctx.deps.computer),
  description: () => 'Type text at the current keyboard focus (Unicode characters).',
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(inst, input) {
    const text = String(input.text || '')
    if (!text) return { output: 'text is required', isError: true }
    await inst.ctx.deps.computer?.type(text)
    return { output: 'Typed ' + text.length + ' characters' }
  }
}

export const ComputerKey: Tool = {
  name: 'computer_key',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.ctx.deps.config().computerUse && Boolean(inst.ctx.deps.computer),
  description: () => 'Press a key combination, e.g. keys ["cmd","v"] or ["ctrl","c"]. Modifiers: cmd/command, ctrl/control, alt/option, shift. Keys: letters, digits, return, tab, space, escape, delete, arrows.',
  schema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string' } } }, required: ['keys'] },
  async run(inst, input) {
    const keys = Array.isArray(input.keys) ? input.keys.map(String) : []
    if (!keys.length) return { output: 'keys is required', isError: true }
    await inst.ctx.deps.computer?.key(keys)
    return { output: 'Pressed ' + keys.join('+') }
  }
}

export const ComputerScroll: Tool = {
  name: 'computer_scroll',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.ctx.deps.config().computerUse && Boolean(inst.ctx.deps.computer),
  description: () => 'Scroll at (x,y) by dy lines (positive = down, negative = up).' + NOTE,
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, dy: { type: 'number' } }, required: ['x', 'y', 'dy'] },
  async run(inst, input) {
    await inst.ctx.deps.computer?.scroll(num(input.x), num(input.y), num(input.dy))
    return { output: 'Scrolled ' + num(input.dy) + ' lines at ' + num(input.x) + ',' + num(input.y) }
  }
}

export const ComputerMove: Tool = {
  name: 'computer_move',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.ctx.deps.config().computerUse && Boolean(inst.ctx.deps.computer),
  description: () => 'Move the mouse cursor to (x,y) without clicking.' + NOTE,
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
  async run(inst, input) {
    await inst.ctx.deps.computer?.move(num(input.x), num(input.y))
    return { output: 'Moved cursor to ' + num(input.x) + ',' + num(input.y) }
  }
}


export const ComputerAx: Tool = {
  name: 'computer_ax',
  group: 'browser',
  readOnly: true,
  parallel: true,
  available: (inst) => inst.ctx.deps.config().computerUse && Boolean(inst.ctx.deps.computer),
  description: () => 'Inspect the frontmost app via the macOS Accessibility tree (roles, titles, descriptions, values). Prefer this over blind coordinate clicking when the UI is accessible. max_nodes defaults to 80.',
  schema: { type: 'object', properties: { max_nodes: { type: 'number' } } },
  async run(inst, input) {
    const d = inst.ctx.deps.computer
    if (!d?.axTree) return { output: 'accessibility tree unavailable', isError: true }
    try {
      const max = Math.max(10, Math.min(Number(input.max_nodes) || 80, 400))
      return { output: await d.axTree(max) }
    } catch (e) { return { output: 'Accessibility tree failed (grant Accessibility permission in System Settings): ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }
}
