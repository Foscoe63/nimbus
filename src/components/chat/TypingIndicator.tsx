import { useT } from '../../lib/i18n/useT'

export function TypingIndicator() {
  const t = useT()
  return (
    <div className="ch-typing" role="status" aria-label={t('chat.typing.aria')}>
      <span />
      <span />
      <span />
    </div>
  )
}