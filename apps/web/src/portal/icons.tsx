import type { ReactNode } from 'react'

/** Same stroke style as the shared icon set. Colour comes from currentColor. */
export function PortalIcon({ name, size = 24 }: { name: 'droplet' | 'send' | 'chevron'; size?: number }) {
  const body: Record<'droplet' | 'send' | 'chevron', ReactNode> = {
    droplet: (
      <path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z" />
    ),
    send: (
      <>
        <path d="m22 2-7 20-4-9-9-4Z" />
        <path d="M22 2 11 13" />
      </>
    ),
    chevron: <path d="m6 9 6 6 6-6" />,
  }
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
      className="shrink-0"
    >
      {body[name]}
    </svg>
  )
}
