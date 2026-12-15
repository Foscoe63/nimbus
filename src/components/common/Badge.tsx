import type { ReactNode } from 'react'

export interface BadgeProps {
  variant?: 'neutral' | 'accent' | 'warning' | 'danger' | 'success'
  size?: 'sm' | 'md'
  children: ReactNode
  className?: string
  title?: string
}

/** Small pill label ("Local only", "Beta", "Recommended"). */
export function Badge({ variant = 'neutral', size = 'sm', children, className, title }: BadgeProps) {
  return <span className={'nb-badge nb-badge-' + variant + ' nb-badge-' + size + ' ' + (className || '')} title={title}>{children}</span>
}

export const LocalOnlyBadge = () => <Badge>Local only</Badge>
export const BetaBadge = () => <Badge>Beta</Badge>
export const RecommendedBadge = () => <Badge variant="accent">Recommended</Badge>
