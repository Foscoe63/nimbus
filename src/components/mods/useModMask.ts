import { useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api'
import type { ModNode } from '../../lib/types'
import { useModsInfo } from './store'

export type ModMask =
  | { kind: 'orig' }
  | { kind: 'text'; text: string }
  | { kind: 'props'; props: Record<string, any> }
  | { kind: 'tree'; tree: ModNode }

const ORIG: ModMask = { kind: 'orig' }
const cache = new Map<string, ModMask>()

/**
 * Ask the mods' ui.render hooks how to draw one transcript row (UserMessage /
 * AssistantMessage / CommandOutput / ToolUse / ToolResult / ToolGroup), the way
 * screen-share style mods expect: they answer with the engine props rewritten
 * (masked text/input/output) or with a full element tree. Debounced so streaming
 * text only fetches once it settles; results cache until the mods redraw (dirty).
 */
export function useModMask(component: string, props: Record<string, any> | null, enabled = true): { mask: ModMask; refresh: () => void } {
  const info = useModsInfo()
  const watching = enabled && info.messageHooks && !!props
  const key = watching ? component + '|' + JSON.stringify(props) : ''
  const [state, setState] = useState<{ key: string; mask: ModMask }>({ key: '', mask: ORIG })
  const gen = useRef(0)

  const lastInfo = useRef(info)

  useEffect(() => {
    if (!watching || !key) return
    // A dirty broadcast (mod toggled, state changed) invalidates cached masks and refetches.
    if (lastInfo.current !== info) { cache.clear(); lastInfo.current = info }
    const hit = cache.get(key)
    if (hit) { setState({ key, mask: hit }); return }
    let alive = true
    const timer = window.setTimeout(() => {
      void api.modsRender(component, 'msg', props).then((res: any) => {
        if (!alive) return
        let mask: ModMask = ORIG
        if (res && typeof res === 'object') {
          if (res.type === 'engine') {
            const p = res.props || {}
            if (typeof p.text === 'string' && props && p.text !== props.text) mask = { kind: 'text', text: p.text }
            else if (props && (('input' in p && JSON.stringify(p.input) !== JSON.stringify(props.input)) || ('output' in p && JSON.stringify(p.output) !== JSON.stringify(props.output)) || ('calls' in p && JSON.stringify(p.calls) !== JSON.stringify((props as any).calls)))) mask = { kind: 'props', props: p }
          } else if (res.type) {
            mask = { kind: 'tree', tree: res }
          }
        }
        cache.set(key, mask)
        setState({ key, mask })
      }).catch(() => undefined)
    }, 120)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [watching, key, component, info]) // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = (): void => {
    cache.delete(key)
    gen.current++
    setState({ key: '', mask: ORIG })
  }
  const mask = watching && state.key === key ? state.mask : ORIG
  void gen.current
  return { mask, refresh }
}