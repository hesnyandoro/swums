import { cx } from '../ui/cx'

/** Reader-only icons. Shared UI icons stay in the library so other surfaces do not pick these up. */
export function ReaderIcon({
  name,
  size = 20,
  className,
}: {
  name: 'back' | 'gauge' | 'pin' | 'ban'
  size?: number
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cx('shrink-0', className)}
    >
      {name === 'back' ? (
        <>
          <path d="M19 12H5" />
          <path d="m12 19-7-7 7-7" />
        </>
      ) : null}
      {name === 'gauge' ? (
        <>
          <path d="m12 14 4-4" />
          <path d="M3.34 19a10 10 0 1 1 17.32 0" />
        </>
      ) : null}
      {name === 'pin' ? (
        <>
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0" />
          <circle cx="12" cy="10" r="3" />
        </>
      ) : null}
      {name === 'ban' ? (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="m4.9 4.9 14.2 14.2" />
        </>
      ) : null}
    </svg>
  )
}
