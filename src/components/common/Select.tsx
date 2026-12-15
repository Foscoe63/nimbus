import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Menu, type MenuItem } from './Menu'

export interface SelectOption<T extends string | number = string> {
  value: T
  label: string
  /** Second line in the dropdown. */
  description?: string
  icon?: ReactNode
  disabled?: boolean
}

export interface SelectProps<T extends string | number = string> {
  value: T | null | undefined
  options: SelectOption<T>[]
  onChange: (v: T) => void
  placeholder?: string
  /** px or CSS length of the button (field variant). */
  width?: number | string
  /** 'field' = grey #363636 box (Code settings); 'plain' = text + chevron, no box (Appearance settings). */
  variant?: 'field' | 'plain'
  size?: 'sm' | 'md'
  disabled?: boolean
  /** Dropdown aligns to the button's start or end edge (default: plain → end, field → start). */
  align?: 'start' | 'end'
  /** Add a Search… field to the dropdown. */
  searchable?: boolean
  className?: string
  'aria-label'?: string
  id?: string
}

/** Dropdown button that opens a checkmark Menu. */
export function Select<T extends string | number = string>({
  value, options, onChange, placeholder = 'Select…', width, variant = 'field', size = 'md', disabled, align, searchable, className, id, ...rest
}: SelectProps<T>) {
  const cur = options.find((o) => o.value === value)
  const items: MenuItem[] = options.map((o) => ({
    id: String(o.value),
    label: o.label,
    description: o.description,
    icon: o.icon,
    disabled: o.disabled,
    checked: o.value === value,
    onSelect: () => onChange(o.value)
  }))
  const end = (align ?? (variant === 'plain' ? 'end' : 'start')) === 'end'
  return (
    <Menu
      items={items}
      disabled={disabled}
      placement={end ? 'bottom-end' : 'bottom-start'}
      searchable={searchable}
      matchAnchorWidth
      minWidth={variant === 'plain' ? 200 : 160}
      trigger={(tp) => (
        <button
          {...tp}
          id={id}
          type="button"
          aria-label={rest['aria-label']}
          disabled={disabled}
          style={{ width: variant === 'field' ? width : undefined }}
          className={'nb-select nb-select-' + variant + ' nb-select-' + size + ' ' + (className || '')}
        >
          <span className={'nb-select-value' + (cur ? '' : ' is-placeholder')}>{cur ? cur.label : placeholder}</span>
          <ChevronDown size={15} aria-hidden />
        </button>
      )}
    />
  )
}
