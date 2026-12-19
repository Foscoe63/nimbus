import { Component, type ReactNode } from 'react'
import { api } from '../../lib/api'
import { getT } from '../../lib/i18n'

interface Props { label: string; children: ReactNode }
interface State { error: Error | null }

/** Catches render crashes in a surface so one bad view can't blank the whole app; logs to the main-process log file. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State { return { error } }

  componentDidCatch(error: Error, info: { componentStack?: string }): void {
    const msg = this.props.label + ' crashed: ' + (error?.message || String(error)) + (info?.componentStack ? '\n' + info.componentStack.slice(0, 1500) : '')
    try { console.error(msg) } catch { /* ignore */ }
    try { void api.logRenderer('error', msg) } catch { /* ignore */ }
  }

  render(): ReactNode {
    if (this.state.error) {
      const t = getT()
      return (
        <div className="eb-fallback" role="alert">
          <h3>{t('common.errorBoundary.title', { label: this.props.label })}</h3>
          <p className="eb-fallback-msg">{this.state.error.message}</p>
          <p className="eb-fallback-hint">{t('common.errorBoundary.hint')}</p>
          <button type="button" className="nb-btn nb-btn-md nb-btn-primary" onClick={() => window.location.reload()}>{t('common.errorBoundary.reload')}</button>
        </div>
      )
    }
    return this.props.children
  }
}