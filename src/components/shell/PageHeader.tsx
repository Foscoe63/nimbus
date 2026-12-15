import type { ReactNode } from 'react'

/** 44px drag-able header that sits level with the traffic lights. Content right of the sidebar controls. */
export function PageHeader({ left, right, className }: { left?: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <header className={'pg-header ' + (className || '')}>
      <div className="pg-header-left">{left}</div>
      <div className="pg-header-right">{right}</div>
    </header>
  )
}