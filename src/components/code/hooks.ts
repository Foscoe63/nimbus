import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/api'
import type { AgentDef, McpServerState, SkillInfo } from '../../lib/types'

export function useSkills(): SkillInfo[] {
  const [s, setS] = useState<SkillInfo[]>([])
  useEffect(() => {
    let revision = 0
    const load = (): void => {
      const requested = ++revision
      api.skillsList().then(x => { if (revision === requested) setS(x) }).catch(() => undefined)
    }
    load()
    const unsubscribe = api.onConfigUpdated(load)
    window.addEventListener('focus', load)
    return () => { revision++; unsubscribe(); window.removeEventListener('focus', load) }
  }, [])
  return s
}
export function useAgents(cwd?: string): AgentDef[] {
  const [s, setS] = useState<AgentDef[]>([])
  useEffect(() => { let d = false; api.agentsList(cwd).then((x) => { if (!d) setS(x) }).catch(() => undefined); return () => { d = true } }, [cwd])
  return s
}
export function useMcp(): { list: McpServerState[]; tools: number } {
  const [list, setList] = useState<McpServerState[]>([])
  const load = useCallback(() => { api.mcpList().then(setList).catch(() => undefined) }, [])
  useEffect(() => { load() }, [load])
  return { list, tools: list.filter((m) => m.status === 'ready').reduce((n, m) => n + m.tools.length, 0) }
}

export function useLocalState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => { try { const r = localStorage.getItem(key); return r ? (JSON.parse(r) as T) : initial } catch { return initial } })
  const set = useCallback((n: T) => { setV(n); try { localStorage.setItem(key, JSON.stringify(n)) } catch { /* ignore */ } }, [key])
  return [v, set]
}
