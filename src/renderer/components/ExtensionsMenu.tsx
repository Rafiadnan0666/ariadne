import React from 'react'
import type { InstalledExtensionDTO } from '../types'
import { Icon } from './Icon'

interface ExtensionsMenuProps {
  isOpen: boolean
  extensions: InstalledExtensionDTO[]
  onClose: () => void
  onManage: () => void
  notify: (message: string, kind?: 'info' | 'success' | 'error' | 'warning') => void
}

export const ExtensionsMenu: React.FC<ExtensionsMenuProps> = ({
  isOpen,
  extensions,
  onClose,
  onManage,
  notify,
}) => {
  if (!isOpen) return null
  const enabled = extensions.filter((extension) => extension.enabled)
  const missing = extensions.filter((extension) => !extension.enabled)

  const openPage = async (extension: InstalledExtensionDTO, kind: 'popup' | 'options') => {
    try {
      if (kind === 'popup') await window.electronAPI.extensions.openPopup(extension.id)
      else await window.electronAPI.extensions.openOptions(extension.id)
      onClose()
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return (
    <div className="extensions-overlay" onMouseDown={onClose}>
      <section
        className="extensions-menu"
        aria-label="Extensions"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="extensions-menu-head">
          <span>
            <Icon name="puzzle" size={15} />
            <strong>Extensions</strong>
            <span className="extensions-count">{enabled.length}</span>
          </span>
          <button className="icon-btn" onClick={onClose} aria-label="Close extensions">
            <Icon name="close" size={14} />
          </button>
        </header>

        <div className="extensions-menu-list">
          {enabled.length === 0 && (
            <div className="extensions-empty">
              <Icon name="puzzle" size={22} />
              <p>No extensions installed</p>
              <small>Load an unpacked folder or a .crx / .zip package from Settings.</small>
            </div>
          )}
          {enabled.map((extension) => (
            <div key={extension.id} className="extensions-row">
              <span className="extensions-icon">
                {extension.icon ? <img src={extension.icon} alt="" /> : <Icon name="puzzle" size={16} />}
              </span>
              <span className="extensions-copy">
                <strong>{extension.name}</strong>
                <small>{extension.description || `Version ${extension.version}`}</small>
              </span>
              {extension.popup && (
                <button
                  className="extensions-action"
                  title="Open popup"
                  onClick={() => void openPage(extension, 'popup')}
                >
                  <Icon name="external" size={13} />
                </button>
              )}
              {extension.optionsPage && (
                <button
                  className="extensions-action"
                  title="Extension options"
                  onClick={() => void openPage(extension, 'options')}
                >
                  <Icon name="settings" size={13} />
                </button>
              )}
            </div>
          ))}
          {missing.length > 0 && (
            <>
              <div className="extensions-section-label">Unavailable</div>
              {missing.map((extension) => (
                <div key={extension.id} className="extensions-row missing">
                  <span className="extensions-icon">
                    <Icon name="alert" size={15} />
                  </span>
                  <span className="extensions-copy">
                    <strong>{extension.name}</strong>
                    <small>{extension.error || 'Not loaded'}</small>
                  </span>
                </div>
              ))}
            </>
          )}
        </div>

        <footer className="extensions-menu-foot">
          <button
            className="text-btn"
            onClick={() => {
              onClose()
              onManage()
            }}
          >
            <Icon name="settings" size={13} /> Manage extensions
          </button>
        </footer>
      </section>
    </div>
  )
}
