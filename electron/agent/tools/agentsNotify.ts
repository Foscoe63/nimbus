import type { Tool } from '../instance'

export const ListAgents: Tool = {
  name: 'ListAgents',
  group: 'core',
  readOnly: true,
  parallel: true,
  description: () => 'List subagents in this run: named teammates and currently known agents with their type, status and whether they run in the background.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const lines: string[] = []
    const handles = Array.from(inst.ctx.handles.values())
    if (!handles.length) lines.push('(no subagents have been started in this run yet)')
    for (const h of handles) {
      const team = h.teamName ? ' team=' + h.teamName : ''
      lines.push((h.name || h.id) + ' (' + h.type + ') status=' + h.status + (h.background ? ' background' : '') + team + ' — ' + h.description)
    }
    const teams = Array.from(inst.ctx.teams.entries()).filter(([, m]) => m.size)
    if (teams.length) lines.push('', 'Teams: ' + teams.map(([name, m]) => name + ' [' + Array.from(m.keys()).join(', ') + ']').join('; '))
    return { output: lines.join('\n') }
  }
}

export const PushNotification: Tool = {
  name: 'PushNotification',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () => 'Send a desktop notification to the user (title + body) and record it in the notification history readable with ReadNotifications. Respects quiet hours configured in Settings.',
  schema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title', 'body'] },
  async run(inst, input) {
    const title = String(input.title || '').trim()
    const body = String(input.body || '').trim()
    if (!title) return { output: 'title is required', isError: true }
    inst.ctx.deps.notifications.push(title, body)
    return { output: 'Notification sent: "' + title + '"' }
  }
}

export const ReadNotifications: Tool = {
  name: 'ReadNotifications',
  group: 'core',
  readOnly: true,
  parallel: true,
  description: () => 'Read the recent notification history (most recent first, up to 50) recorded by PushNotification and system notifications in this app session.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const list = inst.ctx.deps.notifications.list()
    if (!list.length) return { output: '(no notifications recorded yet)' }
    return { output: list.slice(0, 50).map((n) => new Date(n.at).toLocaleString() + ' — ' + n.title + (n.body ? ': ' + n.body : '')).join('\n') }
  }
}
