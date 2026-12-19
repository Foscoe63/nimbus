import { forwardRef, type InputHTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react'
import { Search, X } from 'lucide-react'
import { useT } from '../../lib/i18n/useT'

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'size'> {
  value: string
  onChange: (value: string) => void
  /** Right-side hint, e.g. <Kbd accelerator="CommandOrControl+K" />. Hidden while there is text. */
  hint?: ReactNode
  /** Extra element at the far right (filter / sort button). */
  trailing?: ReactNode
  size?: 'sm' | 'md'
  inputRef?: Ref<HTMLInputElement>
  /** 'filled' (default, grey) or 'outlined' (bordered, accent ring on focus). */
  variant?: 'filled' | 'outlined'
}

/** Magnifier + input + clear button. onChange gives the string. Esc clears when non-empty. */
export function SearchInput({ value, onChange, hint, trailing, size = 'md', inputRef, variant = 'filled', className, placeholder, onKeyDown, ...rest }: SearchInputProps) {
  const t = useT()
  return (
    <div className={'nb-search nb-search-' + size + ' nb-search-' + variant + ' ' + (className || '')}>
      <Search size={size === 'sm' ? 14 : 16} className="nb-search-icon" aria-hidden />
      <input
        {...rest}
        ref={inputRef}
        type="text"
        value={value}
        placeholder={placeholder ?? t('common.searchPlaceholder')}
        aria-label={rest['aria-label'] ?? placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          if (!e.defaultPrevented && e.key === 'Escape' && value) { e.preventDefault(); e.stopPropagation(); onChange('') }
        }}
      />
      {value ? (
        <button type="button" className="nb-search-clear" aria-label={t('common.clearSearch')} onMouseDown={(e) => e.preventDefault()} onClick={() => onChange('')}>
          <X size={14} />
        </button>
      ) : hint ? (
        <span className="nb-search-hint">{hint}</span>
      ) : null}
      {trailing}
    </div>
  )
}

export interface FieldChrome {
  label?: ReactNode
  hint?: ReactNode
  error?: ReactNode
}

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement>, FieldChrome {
  /** Convenience: called with the string value in addition to native onChange. */
  onValueChange?: (v: string) => void
  leading?: ReactNode
  trailing?: ReactNode
  invalid?: boolean
  /** Monospace font (paths, URLs, keys). */
  mono?: boolean
}

/** Themed single-line input with optional label / hint / error. */
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, hint, error, leading, trailing, invalid, mono, onValueChange, onChange, className, id, ...rest }, ref
) {
  const input = (
    <div className={'nb-field' + (invalid || error ? ' is-invalid' : '') + (rest.disabled ? ' is-disabled' : '') + (mono ? ' is-mono' : '') + ' ' + (className || '')}>
      {leading && <span className="nb-field-adorn">{leading}</span>}
      <input ref={ref} id={id} {...rest} onChange={(e) => { onChange?.(e); onValueChange?.(e.target.value) }} />
      {trailing && <span className="nb-field-adorn">{trailing}</span>}
    </div>
  )
  if (!label && !hint && !error) return input
  return (
    <label className="nb-field-wrap">
      {label && <span className="nb-field-label">{label}</span>}
      {input}
      {error ? <span className="nb-field-error">{error}</span> : hint ? <span className="nb-field-hint">{hint}</span> : null}
    </label>
  )
})

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement>, FieldChrome {
  onValueChange?: (v: string) => void
  invalid?: boolean
  mono?: boolean
}

/** Themed multi-line input (vertical resize). */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { label, hint, error, invalid, mono, onValueChange, onChange, className, rows = 4, ...rest }, ref
) {
  const ta = (
    <textarea
      ref={ref}
      rows={rows}
      {...rest}
      className={'nb-textarea' + (invalid || error ? ' is-invalid' : '') + (mono ? ' is-mono' : '') + ' ' + (className || '')}
      onChange={(e) => { onChange?.(e); onValueChange?.(e.target.value) }}
    />
  )
  if (!label && !hint && !error) return ta
  return (
    <label className="nb-field-wrap">
      {label && <span className="nb-field-label">{label}</span>}
      {ta}
      {error ? <span className="nb-field-error">{error}</span> : hint ? <span className="nb-field-hint">{hint}</span> : null}
    </label>
  )
})
