import type { ReactNode } from 'react'
import { useT } from '../../lib/i18n/useT'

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

export const LocalOnlyBadge = () => { const t = useT(); return <Badge>{t('common.badge.localOnly')}</Badge> }
export const BetaBadge = () => { const t = useT(); return <Badge>{t('common.badge.beta')}</Badge> }
export const RecommendedBadge = () => { const t = useT(); return <Badge variant="accent">{t('common.badge.recommended')}</Badge> }
