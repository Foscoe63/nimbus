import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../../lib/api'
import type { ModNode } from '../../lib/types'
import { Modal } from '../common'
import { answerModAsk, setActiveModPane, useActiveModPane, useModAsk, useModsInfo } from './store'
import { ModTree, isEmptyModTree } from './ModTree'
import '../../styles/mods.css'
import { useT } from '../../lib/i18n/useT'

/** The band above the prompt (mods' ui.render AbovePrompt), plus their status lines. Rendered above each composer. */
export function ModBand() {
  const info = useModsInfo()
  const [tree, setTree] = useState<ModNode | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const seq = useRef(0)

  const refresh = useCallback(() => {
    const my = ++seq.current
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      void api.modsRender('AbovePrompt', 'band', { hasSurvey: false, isWorking: info.working, maxRows: 16, bodyColumns: 120, scroll: { bodyRows: 15, offset: 0 } })
        .then((t) => { if (seq.current === my) setTree(isEmptyModTree(t) ? null : t) })
        .catch(() => undefined)
    }, 70)
  }, [info.working])

  useEffect(() => {
    if (!info.band) { setTree(null); return }
    refresh()
    return () => window.clearTimeout(timer.current)
  }, [info, refresh])

  if (!info.band || !tree) return null
  return (
    <div className="mx-band" data-testid="mod-band">
      <ModTree node={tree} ctx={{ component: 'AbovePrompt', requestId: 'band' }} onAfter={refresh} />
    </div>
  )
}

export function ModStatusLine() {
  const info = useModsInfo()
  const lines = (info.status || []).map((x) => x.text).filter(Boolean)
  if (!lines.length) return null
  return <div className="mx-status">{lines.join(' · ')}</div>
}

export function useActiveModPaneInfo() {
  const info = useModsInfo()
  const activePane = useActiveModPane()
  const panes = info.panes || []
  const effective = panes.some((p) => p.id === activePane) ? activePane : (panes.length ? panes[panes.length - 1].id : null)
  const pane = panes.find((p) => p.id === effective) || null
  return { panes, pane, info }
}

export function useModPane() {
  const { panes, pane, info } = useActiveModPaneInfo()
  const [tree, setTree] = useState<ModNode | null>(null)
  const seq = useRef(0)

  const refresh = useCallback(() => {
    const my = ++seq.current
    if (!pane) { setTree(null); return }
    void api.modsRender('Pane', pane.id, { title: pane.title, isFocused: true, bodyColumns: 48, placement: 'dock', scroll: { bodyRows: 40, offset: 0 }, view: {} })
      .then((t) => { if (seq.current === my) setTree(t) })
      .catch(() => undefined)
  }, [pane?.id, pane?.title]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { refresh() }, [info, refresh])

  return { panes, pane, tree, refresh }
}

/** The active mod pane (tabs + body). Docked standalone in Chat; embedded bare as a Code-mode SidePanel tab. */
export function ModPaneView({ bare }: { bare?: boolean }) {
  const t = useT()
  const { panes, pane, tree, refresh } = useModPane()
  if (!pane) return bare ? <div className="mod-pane-empty">{t('mods.pane.empty')}</div> : null
  const inner = (
    <>
      <div className="mod-pane-tabs" role="tablist" aria-label={t('mods.pane.tabsAria')}>
        {panes.map((pn) => (
          <button
            key={pn.id}
            type="button"
            role="tab"
            aria-selected={pn.id === pane.id}
            className={'mod-pane-tab' + (pn.id === pane.id ? ' is-on' : '')}
            onClick={() => setActiveModPane(pn.id)}
          >
            <span>{pn.title}</span>
          </button>
        ))}
        <span className="mod-spacer" />
        <button type="button" className="mod-pane-x" aria-label={t('mods.pane.close')} onClick={() => void api.modsClosePane(pane.id)}>
          <X size={14} />
        </button>
      </div>
      <div className="mod-pane-body">
        <ModTree node={tree} ctx={{ component: 'Pane', requestId: pane.id }} onAfter={refresh} />
      </div>
    </>
  )
  if (bare) return <div className="mod-pane-bare">{inner}</div>
  return (
    <aside className="mod-pane" aria-label={t('mods.pane.aria', { title: pane.title })} data-testid="mod-pane">
      {inner}
    </aside>
  )
}

/** App-level mod surfaces: docked side panes (outside Code mode) and $.ui.ask dialogs. Mount once in the shell. */
export function ModsOverlay({ inCode }: { inCode?: boolean }) {
  const ask = useModAsk()
  return (
    <>
      {!inCode && <ModPaneView />}
      {ask && <ModAskDialog key={ask.id} />}
    </>
  )
}

function ModAskDialog() {
  const t = useT()
  const ask = useModAsk()
  const [other, setOther] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  if (!ask) return null
  const finish = (ans: string | null): void => answerModAsk(ans)
  return (
    <Modal open onClose={() => finish(null)} title={ask.plugin} width={520}>
      <div className="mod-ask">
        {ask.header ? <div className="mod-ask-chip">{ask.header}</div> : null}
        <p className="mod-ask-q">{ask.question}</p>
        <div className="mod-ask-opts">
          {(ask.options || []).map((o) => {
            const on = picked.includes(o)
            return (
              <button
                key={o}
                type="button"
                className={'nb-btn nb-btn-md ' + (on ? 'nb-btn-primary' : 'nb-btn-default')}
                onClick={() => {
                  if (ask.multiSelect) setPicked((cur) => (cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o]))
                  else finish(o)
                }}
              >
                {o}
              </button>
            )
          })}
        </div>
        <div className="mod-ask-other">
          <input
            className="nb-input"
            placeholder={t('mods.ask.answerPlaceholder')}
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && other.trim()) finish(other.trim()) }}
            aria-label={t('mods.ask.answerAria')}
          />
          <button type="button" className="nb-btn nb-btn-md nb-btn-primary" disabled={!other.trim()} onClick={() => finish(other.trim())}>{t('mods.ask.send')}</button>
        </div>
        <div className="mod-ask-foot">
          {ask.multiSelect ? (
            <button type="button" className="nb-btn nb-btn-md nb-btn-primary" disabled={!picked.length} onClick={() => finish(picked.join(', '))}>{t('mods.ask.confirm')}</button>
          ) : null}
          <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => finish(null)}>{t('mods.ask.dismiss')}</button>
        </div>
      </div>
    </Modal>
  )
}