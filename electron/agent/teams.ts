// Run-scoped team registry: named subagents (teammates) addressable by SendMessage.
// Teammates keep their transcript in the run's handle map, so a finished teammate can be
// resumed with full context. Teammate-to-teammate messages are relayed via the parent:
// the parent is notified and the message is queued for the target teammate.
import type { RunContext } from './instance'

export interface TeamMember {
  name: string
  team: string
  id: string
}

export function registerTeammate(ctx: RunContext, name: string | undefined, teamName: string | undefined, id: string, isRoot: boolean): void {
  if (!name || isRoot) return
  const team = teamName || 'default'
  ctx.teams.get(team) || ctx.teams.set(team, new Map())
  ctx.teams.get(team)?.set(name, id)
  ctx.names.set(name, id)
}

export function teammateOf(ctx: RunContext, name: string | undefined): TeamMember | undefined {
  if (!name) return undefined
  for (const [team, members] of ctx.teams) {
    const id = members.get(name)
    if (id) return { name, team, id }
  }
  return undefined
}

export function isTeammateMessage(ctx: RunContext, fromName: string | undefined, to: string): boolean {
  return Boolean(fromName && fromName !== to && teammateOf(ctx, fromName) && teammateOf(ctx, to))
}
