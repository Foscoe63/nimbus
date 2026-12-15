import iconUrl from '../../assets/nimbus-icon.png'

/** Nimbus's app icon (same artwork as the bundle icon), sized with `size`. */
export function NimbusMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <img
      className={className}
      src={iconUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      style={{
        display: 'block',
        borderRadius: Math.max(3, size * 0.22),
        objectFit: 'cover',
        userSelect: 'none'
      }}
    />
  )
}