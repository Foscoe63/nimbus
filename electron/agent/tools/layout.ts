// Multipane window layout tools: inspect and change the Code workspace layout of the focused main window.
import type { AgentInstance, Tool, ToolResult } from '../instance'
import type { LayoutDriverResult, WindowLayoutDriver } from '../../services/windowLayout'
import type { SplitDirection, WindowLayout } from '../../../shared/windowLayout'
import { isSplitDirection, paneRects, panes } from '../../../shared/windowLayout'
import { errText } from './util'

const DIRECTIONS: SplitDirection[] = ['top', 'right', 'bottom', 'left']

const ERROR_TEXT: Record<string, string> = {
  no_window: 'No Nimbus main window is open.',
  window_closed: 'The Nimbus window was closed.',
  window_not_ready: 'The Nimbus window is still loading; try again in a moment.',
  not_main_window: 'That window is not a main Nimbus window.',
  timeout: 'The Nimbus window did not respond to the layout request in time.',
  send_failed: 'Could not reach the Nimbus window.',
  invalid_layout: 'The window reported an invalid layout.',
  layout_unavailable: 'The window layout is not available right now.',
  unknown_pane: 'No pane with that id exists in the current layout.',
  unknown_target_pane: 'No target pane with that id exists in the current layout.',
  unknown_split: 'No splitter with that id exists in the current layout.',
  invalid_direction: 'Direction must be one of: top, right, bottom, left.',
  invalid_session: 'Session id is missing or not a valid code session.',
  unknown_session: 'Unknown session id: no such code session exists.',
  not_a_code_session: 'That session is not a Code session.',
  session_archived: 'That session is archived.',
  session_already_open: 'That session is already open in another pane. Use focus_pane to focus it.',
  cannot_close_last_pane: 'Refused: cannot close the last remaining pane.',
  cannot_move_last_pane: 'Refused: cannot move the last remaining pane.',
  pane_already_focused: 'That pane is already focused.',
  same_pane: 'Refused: source and target pane are the same.',
  target_required: 'A target pane id is required when moving the focused pane.',
  duplicate_pane_id: 'A pane with that id already exists.',
  max_panes: 'Refused: the layout already has the maximum number of panes (8).',
  max_depth: 'Refused: the layout is nested too deeply.',
  invalid_ratio: 'Ratio must be a number between 0 and 1.',
  invalid_command: 'The layout command was malformed.',
  unknown_command: 'Unknown layout command.',
  command_failed: 'The layout command failed.'
}

function errorMessage(error?: string): string {
  const code = error || 'unknown_error'
  const text = ERROR_TEXT[code]
  return text ? text + ' (' + code + ')' : code
}

function driverOf(inst: AgentInstance): WindowLayoutDriver | null {
  const d = (inst.ctx.deps as any)?.layout
  return d && typeof d === 'object' ? (d as WindowLayoutDriver) : null
}

function noDriver(): ToolResult {
  return { output: 'Window layout controls are not available (layout driver missing).', isError: true }
}

function fail(output: string): ToolResult {
  return { output, isError: true }
}

function formatLayout(state: WindowLayout): string {
  const list = panes(state)
  const rects = paneRects(state)
  const lines: string[] = []
  lines.push('Window layout: ' + list.length + ' pane' + (list.length === 1 ? '' : 's') + '; focused=' + state.focusedPaneId + '; sidebar=' + (state.sidebarCollapsed ? 'collapsed' : 'expanded'))
  for (const p of list) {
    const r = rects[p.id]
    const rect = r ? ' rect=' + [r.x, r.y, r.w, r.h].map((n) => Math.round(n * 100) + '%').join(',') : ''
    lines.push('- ' + p.id + (p.id === state.focusedPaneId ? ' (focused)' : '') + ': ' + (p.sessionId ? 'session=' + p.sessionId : 'new-session pane') + rect)
  }
  return lines.join('\n')
}

function resultOrError(res: LayoutDriverResult, done: string): ToolResult {
  if (!res.ok) return fail('Window layout command refused: ' + errorMessage(res.error) + (res.state ? '\n\n' + formatLayout(res.state) : ''))
  return { output: done + (res.state ? '\n\n' + formatLayout(res.state) : '') }
}

function cleanPaneId(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

export const GetWindowLayout: Tool = {
  name: 'get_window_layout',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () =>
    'Read the multipane layout of the focused Nimbus main window Code workspace: pane ids, which session each pane shows, which pane is focused, split rectangles and whether the sidebar is collapsed.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const driver = driverOf(inst)
    if (!driver) return noDriver()
    try {
      const res = await driver.getLayout()
      if (!res.ok) return fail('Could not read the window layout: ' + errorMessage(res.error) + (res.state ? '\n\n' + formatLayout(res.state) : ''))
      if (!res.state) return fail('Could not read the window layout: the window returned no state.')
      return { output: formatLayout(res.state) }
    } catch (e) {
      return fail('Could not read the window layout: ' + errText(e))
    }
  }
}

export const OpenSessionIn: Tool = {
  name: 'open_session_in',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () =>
    'Open an existing code session in a new pane split off the focused pane (or pane_id) of the focused Nimbus main window. Directions: right (side by side), left, top, bottom. Refuses unknown sessions, archived/non-code sessions, sessions already open in another pane, and layouts at the max pane count.',
  schema: {
    type: 'object',
    properties: {
      session_id: { type: 'string', description: 'Id of an existing code session to show in the new pane.' },
      direction: { type: 'string', enum: DIRECTIONS, description: 'Where to place the new pane relative to the target pane (default: right).' },
      pane_id: { type: 'string', description: 'Optional pane id to split; defaults to the focused pane.' }
    },
    required: ['session_id']
  },
  async run(inst, input) {
    const driver = driverOf(inst)
    if (!driver) return noDriver()
    const sessionId = typeof input.session_id === 'string' ? input.session_id.trim() : ''
    if (!sessionId) return fail('session_id is required.')
    const direction = input.direction === undefined ? 'right' : input.direction
    if (!isSplitDirection(direction)) return fail(errorMessage('invalid_direction'))
    try {
      const res = await driver.openSessionIn({ sessionId, direction, paneId: cleanPaneId(input.pane_id) })
      return resultOrError(res, 'Opened session ' + sessionId + ' in a ' + direction + ' split.')
    } catch (e) {
      return fail('open_session_in failed: ' + errText(e))
    }
  }
}

export const CloseSplit: Tool = {
  name: 'close_split',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () =>
    'Close a pane in the focused Nimbus main window multipane layout (defaults to the focused pane). Refuses to close the last remaining pane. The session itself is not deleted.',
  schema: {
    type: 'object',
    properties: {
      pane_id: { type: 'string', description: 'Optional pane id to close; defaults to the focused pane.' }
    }
  },
  async run(inst, input) {
    const driver = driverOf(inst)
    if (!driver) return noDriver()
    try {
      const res = await driver.closeSplit({ paneId: cleanPaneId(input.pane_id) })
      return resultOrError(res, 'Closed the pane.')
    } catch (e) {
      return fail('close_split failed: ' + errText(e))
    }
  }
}

export const SetSidebarCollapsed: Tool = {
  name: 'set_sidebar_collapsed',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () =>
    'Collapse or expand the left sidebar of the focused Nimbus main window Code workspace (updates the window layout sidebar flag).',
  schema: {
    type: 'object',
    properties: {
      collapsed: { type: 'boolean', description: 'true collapses the sidebar, false expands it.' }
    },
    required: ['collapsed']
  },
  async run(inst, input) {
    const driver = driverOf(inst)
    if (!driver) return noDriver()
    if (typeof input.collapsed !== 'boolean') return fail('collapsed must be true or false.')
    try {
      const res = await driver.setSidebarCollapsed(input.collapsed)
      return resultOrError(res, input.collapsed ? 'Collapsed the sidebar.' : 'Expanded the sidebar.')
    } catch (e) {
      return fail('set_sidebar_collapsed failed: ' + errText(e))
    }
  }
}

export const FocusPane: Tool = {
  name: 'focus_pane',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () =>
    'Move keyboard focus to a pane in the focused Nimbus main window. Pass pane_id to focus a specific pane, or direction (left/right/top/bottom) to move focus spatially to the neighbouring pane.',
  schema: {
    type: 'object',
    properties: {
      pane_id: { type: 'string', description: 'Pane id to focus.' },
      direction: { type: 'string', enum: DIRECTIONS, description: 'Move focus to the neighbouring pane in this direction.' }
    }
  },
  async run(inst, input) {
    const driver = driverOf(inst)
    if (!driver) return noDriver()
    const paneId = cleanPaneId(input.pane_id)
    const direction = input.direction
    if (!paneId && direction === undefined) return fail('Pass either pane_id or direction.')
    if (direction !== undefined && !isSplitDirection(direction)) return fail(errorMessage('invalid_direction'))
    try {
      const res = await driver.focusPane({ paneId, direction: isSplitDirection(direction) ? direction : undefined })
      return resultOrError(res, paneId ? 'Focused pane ' + paneId + '.' : 'Moved focus ' + direction + '.')
    } catch (e) {
      return fail('focus_pane failed: ' + errText(e))
    }
  }
}

export const MovePane: Tool = {
  name: 'move_pane',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () =>
    'Move a pane in the focused Nimbus main window layout next to another pane in the given direction. pane_id defaults to the focused pane; target_pane_id defaults to the focused pane when moving another pane. Keeps the moved pane session.',
  schema: {
    type: 'object',
    properties: {
      pane_id: { type: 'string', description: 'Optional pane id to move; defaults to the focused pane.' },
      target_pane_id: { type: 'string', description: 'Optional pane id to move next to; defaults to the focused pane when different from pane_id.' },
      direction: { type: 'string', enum: DIRECTIONS, description: 'Side of the target pane to move the pane to.' }
    },
    required: ['direction']
  },
  async run(inst, input) {
    const driver = driverOf(inst)
    if (!driver) return noDriver()
    if (!isSplitDirection(input.direction)) return fail(errorMessage('invalid_direction'))
    try {
      const res = await driver.movePane({ paneId: cleanPaneId(input.pane_id), targetPaneId: cleanPaneId(input.target_pane_id), direction: input.direction })
      return resultOrError(res, 'Moved the pane to the ' + input.direction + '.')
    } catch (e) {
      return fail('move_pane failed: ' + errText(e))
    }
  }
}

export const LAYOUT_TOOLS: Tool[] = [GetWindowLayout, OpenSessionIn, CloseSplit, SetSidebarCollapsed, FocusPane, MovePane]
