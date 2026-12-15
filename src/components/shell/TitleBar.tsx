import { ChevronLeft, ChevronRight, Code2, MessageCircle, PanelLeft } from 'lucide-react'
import { IconButton, Segmented } from '../common'
import type { AppMode } from '../../lib/types'

export interface TitleBarProps {
  sidebarOpen: boolean
  mode: AppMode
  canBack: boolean
  canForward: boolean
  accel: { sidebar: string; back: string; forward: string }
  onToggleSidebar(): void
  onBack(): void
  onForward(): void
  onMode(m: AppMode): void
}

/** The drag strip plus the controls next to the traffic lights: sidebar toggle, history, Chat | Code. */
export function TitleBar(p: TitleBarProps) {
  return (
    <>
      <div className="tb-drag" aria-hidden="true" />
      <div className={'tb-controls' + (p.sidebarOpen ? ' is-open' : '')}>
        <IconButton
          label={p.sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          icon={<PanelLeft size={17} />}
          shortcut={p.accel.sidebar}
          onClick={p.onToggleSidebar}
        />
        <div className="tb-history">
          <IconButton label="Back" icon={<ChevronLeft size={17} />} shortcut={p.accel.back} disabled={!p.canBack} onClick={p.onBack} />
          <IconButton label="Forward" icon={<ChevronRight size={17} />} shortcut={p.accel.forward} disabled={!p.canForward} onClick={p.onForward} />
        </div>
        <Segmented<AppMode>
          size="md"
          aria-label="Mode"
          className="tb-mode"
          value={p.mode}
          onChange={p.onMode}
          options={[
            { value: 'chat', icon: <MessageCircle size={16} />, title: 'Chat' },
            { value: 'code', icon: <Code2 size={16} />, title: 'Code' }
          ]}
        />
      </div>
    </>
  )
}