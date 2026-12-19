import { useId, useRef, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useEscape, useFocusTrap } from './hooks'
import { useT } from '../../lib/i18n/useT'

export interface ModalProps {
  open: boolean
  onClose: () => void
  title?: ReactNode
  /** px number or CSS length. Default 520. Settings: 1020. */
  width?: number | string
  /** px number or CSS length. Default: fit content. Settings: 775. */
  height?: number | string
  hideHeader?: boolean
  children: ReactNode
  className?: string
  /** 'center' (default) or 'top' (Search modal sits in the upper third). */
  placement?: 'center' | 'top'
  /** Make the body scroll (default false: body is a flex column; children manage their own scrolling). */
  bodyScroll?: boolean
  closeOnBackdrop?: boolean
  closeOnEsc?: boolean
  /** Extra content on the right of the header, before the ✕. */
  headerActions?: ReactNode
  /** Accessible name when there is no string title. */
  ariaLabel?: string
}

/** Centered dialog over a dimmed backdrop. Portaled, focus-trapped, Esc / outside-click to close. */
export function Modal({
  open, onClose, title, width = 520, height, hideHeader, children, className, placement = 'center',
  bodyScroll, closeOnBackdrop = true, closeOnEsc = true, headerActions, ariaLabel
}: ModalProps) {
  const t = useT()
  const ref = useRef<HTMLDivElement | null>(null)
  const down = useRef(false)
  const titleId = useId()
  useEscape(open && closeOnEsc, onClose)
  useFocusTrap(ref, open)
  if (!open) return null
  const style: CSSProperties = { width, height }
  return createPortal(
    <div
      className={'nb-modal-backdrop' + (placement === 'top' ? ' is-top' : '')}
      onMouseDown={(e) => { down.current = e.target === e.currentTarget }}
      onClick={(e) => { if (closeOnBackdrop && down.current && e.target === e.currentTarget) onClose(); down.current = false }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={!hideHeader && title ? titleId : undefined}
        aria-label={hideHeader || !title ? ariaLabel : undefined}
        tabIndex={-1}
        className={'nb-modal ' + (className || '')}
        style={style}
      >
        {!hideHeader && (
          <div className="nb-modal-header">
            <h2 className="nb-modal-title" id={titleId}>{title}</h2>
            {headerActions}
            <button type="button" className="nb-modal-close" aria-label={t('common.close')} onClick={onClose}>
              <X size={18} />
            </button>
          </div>
        )}
        <div className={'nb-modal-body' + (bodyScroll ? ' is-scroll' : '')}>{children}</div>
      </div>
    </div>,
    document.body
  )
}

export interface ConfirmDialogProps {
  open: boolean
  title: string
  description?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** Red confirm button for destructive actions. */
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** Small yes/no dialog built on Modal. */
export function ConfirmDialog({ open, title, description, confirmLabel, cancelLabel, danger, onConfirm, onCancel }: ConfirmDialogProps) {
  const t = useT()
  return (
    <Modal open={open} onClose={onCancel} title={title} width={440} className="nb-confirm">
      <div className="nb-confirm-body">
        {description && <div className="nb-confirm-desc">{description}</div>}
        <div className="nb-confirm-actions">
          <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={onCancel}>{cancelLabel ?? t('common.cancel')}</button>
          <button type="button" data-autofocus className={'nb-btn nb-btn-md ' + (danger ? 'nb-btn-danger' : 'nb-btn-primary')} onClick={onConfirm}>{confirmLabel ?? t('common.confirm')}</button>
        </div>
      </div>
    </Modal>
  )
}
