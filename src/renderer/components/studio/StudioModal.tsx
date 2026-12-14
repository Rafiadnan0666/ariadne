import React, { useEffect } from 'react'
import { Icon } from '../Icon'

interface StudioModalProps {
  title: string
  subtitle?: string
  onClose: () => void
  children: React.ReactNode
  footer?: React.ReactNode
  wide?: boolean
}

/**
 * Shared dialog chrome for Studio. It lives inside the workspace root, above
 * the canvas, so it never needs a native overlay or a second window.
 */
export const StudioModal: React.FC<StudioModalProps> = ({ title, subtitle, onClose, children, footer, wide }) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div
      className="studio-modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className={`studio-modal ${wide ? 'is-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="studio-modal-head">
          <div>
            <strong>{title}</strong>
            {subtitle && <span>{subtitle}</span>}
          </div>
          <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close dialog">
            <Icon name="close" size={15} />
          </button>
        </header>
        <div className="studio-modal-body">{children}</div>
        {footer && <footer className="studio-modal-foot">{footer}</footer>}
      </div>
    </div>
  )
}
