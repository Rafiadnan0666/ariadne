import React from 'react'

interface LogoProps {
  size?: number
  /** Draw the dark rounded-square app tile behind the mark. */
  withBackground?: boolean
  className?: string
  title?: string
}

/**
 * Ariadne's mark: three concentric thread rings with the orange thread running
 * through the centre. The geometry matches build/icon.svg so the window icon,
 * new-tab page, tab rail and AI surfaces all read as the same product.
 */
export const Logo: React.FC<LogoProps> = ({ size = 24, withBackground = false, className, title }) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 512 512"
    role={title ? 'img' : undefined}
    aria-hidden={title ? undefined : true}
    focusable="false"
  >
    {title && <title>{title}</title>}
    {withBackground && <rect width="512" height="512" rx="112" fill="#14122B" />}
    <g transform="translate(96 76) scale(1.6)">
      <g
        fill="none"
        stroke={withBackground ? '#F4EFE6' : 'currentColor'}
        strokeWidth="9"
        strokeLinecap="round"
      >
        <path d="M77.22 185.00 A88 88 0 1 1 122.78 185.00" />
        <path d="M118.13 40.71 A62 62 0 1 1 81.87 40.71" />
        <path d="M87.69 133.83 A36 36 0 1 1 112.31 133.83" />
      </g>
      <path
        d="M100 204 V175 A75 75 0 0 1 100 25 V51 A49 49 0 0 1 100 149 V112"
        fill="none"
        stroke="#FF6B4A"
        strokeWidth="6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="100" cy="100" r="8" fill="#FF6B4A" />
    </g>
  </svg>
)
