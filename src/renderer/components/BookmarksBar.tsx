import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BookmarkDTO } from '../types'
import { Icon } from './Icon'

interface BookmarksBarProps {
  bookmarks: BookmarkDTO[]
  onNavigate: (url: string) => void
  onAdd: (bookmark: { title: string; url: string; folderId?: string }) => void
  onAddFolder: (title: string, parentId?: string) => void
  onUpdate: (id: string, updates: { title?: string; url?: string; folderId?: string | null }) => void
  onDelete: (id: string) => void
  onToggle: () => void
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

interface MenuState {
  x: number
  y: number
  bookmark: BookmarkDTO
}

type EditorMode = 'bookmark' | 'folder' | 'edit'

interface EditorState {
  mode: EditorMode
  bookmark?: BookmarkDTO
  parentId?: string
}

interface FolderOption {
  id: string
  title: string
  depth: number
}

export const BookmarksBar: React.FC<BookmarksBarProps> = ({
  bookmarks,
  onNavigate,
  onAdd,
  onAddFolder,
  onUpdate,
  onDelete,
  onToggle,
}) => {
  const [openFolderId, setOpenFolderId] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [formTitle, setFormTitle] = useState('')
  const [formUrl, setFormUrl] = useState('')
  const [formFolder, setFormFolder] = useState('')
  const [formError, setFormError] = useState('')
  const titleInputRef = useRef<HTMLInputElement>(null)
  const barRef = useRef<HTMLDivElement>(null)

  const roots = bookmarks.filter((bookmark) => !bookmark.parentId)
  const openFolder = openFolderId ? bookmarks.find((bookmark) => bookmark.id === openFolderId) : null
  const childrenOf = useCallback(
    (parentId?: string) => bookmarks.filter((bookmark) => bookmark.parentId === (parentId || undefined)),
    [bookmarks]
  )

  useEffect(() => {
    const dismiss = (event: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        setOpenFolderId(null)
        setAddMenuOpen(false)
        setMenu(null)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenFolderId(null)
        setAddMenuOpen(false)
        setMenu(null)
        setEditor(null)
      }
    }
    document.addEventListener('mousedown', dismiss)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', dismiss)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    if (!editor) return
    const timer = window.setTimeout(() => {
      titleInputRef.current?.focus()
      titleInputRef.current?.select()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [editor])

  const folderOptions = useMemo<FolderOption[]>(() => {
    const excluded = new Set<string>()
    if (editor?.bookmark?.isFolder) {
      const mark = (id: string) => {
        excluded.add(id)
        for (const child of bookmarks) {
          if (child.parentId === id) mark(child.id)
        }
      }
      mark(editor.bookmark.id)
    }
    const options: FolderOption[] = []
    const walk = (parentId: string | undefined, depth: number) => {
      for (const bookmark of bookmarks) {
        if (!bookmark.isFolder || bookmark.parentId !== parentId || excluded.has(bookmark.id)) continue
        options.push({ id: bookmark.id, title: bookmark.title || 'Folder', depth })
        walk(bookmark.id, depth + 1)
      }
    }
    walk(undefined, 0)
    return options
  }, [bookmarks, editor?.bookmark?.id, editor?.bookmark?.isFolder])

  const openEditor = (next: EditorState, title = '', url = '', folder = '') => {
    setEditor(next)
    setFormTitle(title)
    setFormUrl(url)
    setFormFolder(folder)
    setFormError('')
    setMenu(null)
    setAddMenuOpen(false)
  }

  const promptEdit = (bookmark: BookmarkDTO) => {
    openEditor({ mode: 'edit', bookmark }, bookmark.title, bookmark.url, bookmark.parentId || '')
  }

  const promptNewBookmark = (folderId?: string) => {
    openEditor({ mode: 'bookmark', parentId: folderId }, '', 'https://', folderId || '')
  }

  const promptNewFolder = (parentId?: string) => {
    openEditor({ mode: 'folder', parentId }, '', '', parentId || '')
  }

  const closeEditor = () => {
    setEditor(null)
    setFormError('')
  }

  const submitEditor = () => {
    if (!editor) return
    const title = formTitle.trim()
    if (!title) {
      setFormError(editor.mode === 'folder' ? 'Enter a folder name.' : 'Enter a bookmark name.')
      titleInputRef.current?.focus()
      return
    }

    if (editor.mode === 'folder') {
      if (editor.bookmark) onUpdate(editor.bookmark.id, { title, folderId: formFolder || null })
      else onAddFolder(title, formFolder || undefined)
      closeEditor()
      return
    }

    const raw = formUrl.trim()
    if (!raw) {
      setFormError('Enter a URL.')
      return
    }
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
    let normalized: string
    try {
      const parsed = new URL(candidate)
      if (!['http:', 'https:', 'file:', 'about:'].includes(parsed.protocol)) {
        throw new Error('unsupported protocol')
      }
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) {
        throw new Error('missing host')
      }
      normalized = parsed.href
    } catch {
      setFormError('Enter a valid web address, for example https://example.com.')
      return
    }

    if (editor.mode === 'edit' && editor.bookmark) {
      onUpdate(editor.bookmark.id, { title, url: normalized, folderId: formFolder || null })
    } else {
      onAdd({ title, url: normalized, folderId: formFolder || undefined })
    }
    closeEditor()
  }

  const openMenu = (bookmark: BookmarkDTO, event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({
      x: Math.min(event.clientX, window.innerWidth - 220),
      y: Math.min(event.clientY, window.innerHeight - 260),
      bookmark,
    })
  }

  return (
    <div className="bookmarks-bar" ref={barRef}>
      <div className="bookmarks-items">
        {roots.map((bookmark) => (
          <button
            key={bookmark.id}
            className={`bookmark-chip ${bookmark.isFolder ? 'folder' : ''} ${openFolderId === bookmark.id ? 'active' : ''}`}
            title={bookmark.isFolder ? bookmark.title : `${bookmark.title}\n${bookmark.url}`}
            onClick={() => {
              if (bookmark.isFolder) {
                setOpenFolderId((current) => (current === bookmark.id ? null : bookmark.id))
              } else {
                onNavigate(bookmark.url)
              }
            }}
            onContextMenu={(event) => openMenu(bookmark, event)}
          >
            <Icon name={bookmark.isFolder ? 'folder' : 'star'} size={13} filled={!bookmark.isFolder} />
            <span>{bookmark.title || (bookmark.isFolder ? 'Folder' : hostOf(bookmark.url))}</span>
            {bookmark.isFolder && <Icon name="chevron" size={11} />}
          </button>
        ))}
        {roots.length === 0 && (
          <span className="bookmarks-empty">Bookmarks you save appear here. Press Ctrl+D on a page.</span>
        )}
      </div>

      <div className="bookmarks-actions">
        <button
          className={`icon-btn ${addMenuOpen ? 'active' : ''}`}
          title="Add bookmark or folder"
          aria-label="Add bookmark or folder"
          onClick={() => setAddMenuOpen((open) => !open)}
        >
          <Icon name="plus" size={14} />
        </button>
        <button className="icon-btn" title="Hide bookmarks bar (Ctrl+Shift+B)" aria-label="Hide bookmarks bar" onClick={onToggle}>
          <Icon name="chevron" size={14} className="rotate-180" />
        </button>
      </div>

      {addMenuOpen && (
        <div className="bookmarks-menu add" role="menu">
          <button role="menuitem" onClick={() => promptNewBookmark(undefined)}>
            <Icon name="star" size={14} /> Add bookmark
          </button>
          <button role="menuitem" onClick={() => promptNewFolder(undefined)}>
            <Icon name="folder" size={14} /> New folder
          </button>
        </div>
      )}

      {openFolder && (
        <div className="bookmarks-folder" role="menu" aria-label={openFolder.title}>
          <div className="bookmarks-folder-head">
            <Icon name="folder" size={13} />
            <strong>{openFolder.title}</strong>
          </div>
          {childrenOf(openFolder.id).length === 0 && <div className="bookmarks-folder-empty">This folder is empty.</div>}
          {childrenOf(openFolder.id).map((child) =>
            child.isFolder ? (
              <div key={child.id} className="bookmarks-folder-group">
                <div className="bookmarks-folder-group-head">
                  <Icon name="folder" size={12} />
                  {child.title}
                </div>
                {childrenOf(child.id).map((leaf) => (
                  <button
                    key={leaf.id}
                    className="bookmarks-folder-row"
                    role="menuitem"
                    onClick={() => {
                      setOpenFolderId(null)
                      onNavigate(leaf.url)
                    }}
                    onContextMenu={(event) => openMenu(leaf, event)}
                  >
                    <Icon name="star" size={11} filled />
                    <span>{leaf.title || hostOf(leaf.url)}</span>
                    <span className="bookmarks-folder-host">{hostOf(leaf.url)}</span>
                  </button>
                ))}
              </div>
            ) : (
              <button
                key={child.id}
                className="bookmarks-folder-row"
                role="menuitem"
                onClick={() => {
                  setOpenFolderId(null)
                  onNavigate(child.url)
                }}
                onContextMenu={(event) => openMenu(child, event)}
              >
                <Icon name="star" size={11} filled />
                <span>{child.title || hostOf(child.url)}</span>
                <span className="bookmarks-folder-host">{hostOf(child.url)}</span>
              </button>
            )
          )}
          <div className="bookmarks-folder-foot">
            <button className="text-btn" onClick={() => promptNewBookmark(openFolder.id)}>
              <Icon name="plus" size={12} /> Add bookmark
            </button>
            <button className="text-btn" onClick={() => promptNewFolder(openFolder.id)}>
              <Icon name="folder" size={12} /> New folder
            </button>
          </div>
        </div>
      )}

      {menu && (
        <>
          <div className="menu-scrim" onMouseDown={() => setMenu(null)} />
          <div
            className="context-menu bookmarks-context"
            style={{ left: menu.x, top: menu.y }}
            role="menu"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="context-menu-title">{menu.bookmark.title || hostOf(menu.bookmark.url)}</div>
            {!menu.bookmark.isFolder && (
              <button
                role="menuitem"
                onClick={() => {
                  onNavigate(menu.bookmark.url)
                  setMenu(null)
                }}
              >
                <Icon name="external" size={14} /> Open
              </button>
            )}
            <button
              role="menuitem"
              onClick={() => {
                promptEdit(menu.bookmark)
                setMenu(null)
              }}
            >
              <Icon name="settings" size={14} /> Edit
            </button>
            {menu.bookmark.isFolder && (
              <button
                role="menuitem"
                onClick={() => {
                  promptNewBookmark(menu.bookmark.id)
                  setMenu(null)
                }}
              >
                <Icon name="plus" size={14} /> Add bookmark here
              </button>
            )}
            <div className="context-menu-sep" />
            <button
              role="menuitem"
              className="danger"
              onClick={() => {
                onDelete(menu.bookmark.id)
                setMenu(null)
                if (openFolderId === menu.bookmark.id) setOpenFolderId(null)
              }}
            >
              <Icon name="trash" size={14} /> Delete
            </button>
          </div>
        </>
      )}

      {editor && (
        <div className="bookmark-editor-overlay" onMouseDown={closeEditor}>
          <form
            className="bookmark-editor"
            role="dialog"
            aria-modal="true"
            aria-label={editor.mode === 'folder' ? 'Folder settings' : 'Bookmark settings'}
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              submitEditor()
            }}
          >
            <header className="bookmark-editor-head">
              <span>
                <Icon name={editor.mode === 'folder' ? 'folder' : 'star'} size={16} filled={editor.mode !== 'folder'} />
                <strong>
                  {editor.mode === 'edit'
                    ? editor.bookmark?.isFolder
                      ? 'Edit folder'
                      : 'Edit bookmark'
                    : editor.mode === 'folder'
                      ? 'New folder'
                      : 'Add bookmark'}
                </strong>
              </span>
              <button type="button" className="icon-btn" onClick={closeEditor} aria-label="Close">
                <Icon name="close" size={14} />
              </button>
            </header>

            <label className="field">
              <span>{editor.mode === 'folder' ? 'Folder name' : 'Name'}</span>
              <input
                ref={titleInputRef}
                value={formTitle}
                onChange={(event) => setFormTitle(event.target.value)}
                placeholder={editor.mode === 'folder' ? 'Research' : 'Page title'}
              />
            </label>

            {editor.mode !== 'folder' && (
              <label className="field">
                <span>URL</span>
                <input
                  value={formUrl}
                  onChange={(event) => setFormUrl(event.target.value)}
                  placeholder="https://example.com"
                  spellCheck={false}
                />
              </label>
            )}

            <label className="field">
              <span>Folder</span>
              <select value={formFolder} onChange={(event) => setFormFolder(event.target.value)}>
                <option value="">Bookmarks bar</option>
                {folderOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.depth > 0 ? `${'— '.repeat(option.depth)}` : ''}
                    {option.title}
                  </option>
                ))}
              </select>
            </label>

            {formError && <div className="bookmark-editor-error">{formError}</div>}

            <footer className="bookmark-editor-actions">
              <button type="button" className="text-btn" onClick={closeEditor}>
                Cancel
              </button>
              <button type="submit" className="primary-btn small">
                {editor.mode === 'edit' ? 'Save changes' : editor.mode === 'folder' ? 'Create folder' : 'Add bookmark'}
              </button>
            </footer>
          </form>
        </div>
      )}
    </div>
  )
}
