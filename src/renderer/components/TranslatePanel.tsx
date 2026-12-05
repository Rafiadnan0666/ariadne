import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TabDTO } from '../types'
import { Icon } from './Icon'

interface TranslatePanelProps {
  isOpen: boolean
  onClose: () => void
  tab: TabDTO | null
  targetLanguage: string
  onTargetLanguageChange: (language: string) => void
  autoAction?: 'page' | 'selection' | null
  onAutoActionHandled?: () => void
  notify: (text: string, kind?: 'info' | 'error' | 'success' | 'warning') => void
}

const LANGUAGES: Array<{ code: string; name: string }> = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'id', name: 'Indonesian' },
  { code: 'ms', name: 'Malay' },
  { code: 'tr', name: 'Turkish' },
  { code: 'ru', name: 'Russian' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'ar', name: 'Arabic' },
  { code: 'hi', name: 'Hindi' },
  { code: 'bn', name: 'Bengali' },
  { code: 'th', name: 'Thai' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'zh-CN', name: 'Chinese (Simplified)' },
  { code: 'zh-TW', name: 'Chinese (Traditional)' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'pl', name: 'Polish' },
  { code: 'sv', name: 'Swedish' },
  { code: 'da', name: 'Danish' },
  { code: 'fi', name: 'Finnish' },
  { code: 'no', name: 'Norwegian' },
  { code: 'cs', name: 'Czech' },
  { code: 'ro', name: 'Romanian' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'el', name: 'Greek' },
  { code: 'he', name: 'Hebrew' },
  { code: 'fa', name: 'Persian' },
  { code: 'ur', name: 'Urdu' },
  { code: 'fil', name: 'Filipino' },
]

function languageName(code: string): string {
  return LANGUAGES.find((language) => language.code === code)?.name || code
}

export const TranslatePanel: React.FC<TranslatePanelProps> = ({
  isOpen,
  onClose,
  tab,
  targetLanguage,
  onTargetLanguageChange,
  autoAction,
  onAutoActionHandled,
  notify,
}) => {
  const [selection, setSelection] = useState('')
  const [selectionResult, setSelectionResult] = useState<{ text: string; source: string } | null>(null)
  const [selectionBusy, setSelectionBusy] = useState(false)
  const [pageBusy, setPageBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [translatedTabs, setTranslatedTabs] = useState<Record<string, { target: string; count: number }>>({})
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const selectionRef = useRef<HTMLTextAreaElement>(null)
  const lastUrlRef = useRef<{ tabId: string; url: string } | null>(null)

  const translated = tab ? translatedTabs[tab.id] : undefined
  const pageIsTranslated = Boolean(translated)
  const translationOutdated = Boolean(translated && translated.target !== targetLanguage)

  // A translated page is restored by reloading; forget per-tab state when the
  // tab navigates elsewhere so the button does not claim a stale translation.
  useEffect(() => {
    if (!tab) return
    const previous = lastUrlRef.current
    lastUrlRef.current = { tabId: tab.id, url: tab.url }
    if (previous && previous.tabId === tab.id && previous.url !== tab.url) {
      setTranslatedTabs((current) => {
        if (!(tab.id in current)) return current
        const next = { ...current }
        delete next[tab.id]
        return next
      })
    }
  }, [tab?.id, tab?.url])

  const focusSelection = useCallback(async () => {
    try {
      const text = await window.electronAPI.tab.getSelection()
      if (typeof text === 'string' && text.trim()) setSelection(text.trim())
    } catch {
      /* page may not be ready */
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return
    setError('')
    setSelectionResult(null)
    setCopied(false)
    void focusSelection()
  }, [isOpen, tab?.id, focusSelection])

  useEffect(() => {
    if (!isOpen) return
    const unsubscribe = window.electronAPI.translate.onProgress((payload) => {
      if (!tab || payload.tabId !== tab.id) return
      if (payload.phase === 'done') {
        setProgress(null)
        return
      }
      setProgress({ done: payload.done, total: payload.total })
    })
    return () => unsubscribe()
  }, [isOpen, tab?.id])

  const translateSelection = useCallback(async () => {
    const text = (selection || (await window.electronAPI.tab.getSelection()) || '').trim()
    if (!text) {
      setError('Select some text on the page first, or paste it above.')
      selectionRef.current?.focus()
      return
    }
    setSelectionBusy(true)
    setError('')
    setCopied(false)
    try {
      const result = await window.electronAPI.translate.text(text, targetLanguage)
      setSelectionResult({ text: result.text, source: result.detectedSource })
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setSelectionBusy(false)
    }
  }, [selection, targetLanguage])

  const translatePageAction = useCallback(async () => {
    if (!tab) {
      setError('Open a web page first.')
      return
    }
    setPageBusy(true)
    setError('')
    try {
      if (pageIsTranslated && !translationOutdated) {
        await window.electronAPI.translate.restore(tab.id)
        setTranslatedTabs((current) => {
          const next = { ...current }
          delete next[tab.id]
          return next
        })
        notify('Original page restored', 'success')
        return
      }
      const result = await window.electronAPI.translate.page(tab.id, targetLanguage)
      if (result.translated > 0) {
        setTranslatedTabs((current) => ({
          ...current,
          [tab.id]: { target: targetLanguage, count: result.translated },
        }))
        notify(`Translated ${result.translated} text blocks to ${languageName(targetLanguage)}`, 'success')
      } else {
        setError('This page has no readable text to translate.')
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setPageBusy(false)
      setProgress(null)
    }
  }, [tab, pageIsTranslated, translationOutdated, targetLanguage, notify])

  const copyResult = useCallback(async () => {
    if (!selectionResult) return
    try {
      await navigator.clipboard.writeText(selectionResult.text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      notify('Could not copy the translation', 'error')
    }
  }, [selectionResult, notify])

  const autoActionRef = useRef<'page' | 'selection' | null>(null)
  useEffect(() => {
    if (!isOpen) {
      autoActionRef.current = null
      return
    }
    if (!autoAction || autoActionRef.current === autoAction) return
    autoActionRef.current = autoAction
    const timer = window.setTimeout(() => {
      if (autoAction === 'page') void translatePageAction()
      else void translateSelection()
    }, 80)
    onAutoActionHandled?.()
    return () => window.clearTimeout(timer)
  }, [isOpen, autoAction, translatePageAction, translateSelection, onAutoActionHandled])

  if (!isOpen) return null

  const progressLabel = useMemo(() => {
    if (!progress || progress.total <= 0) return 'Translating page…'
    return `Translating ${Math.min(progress.done, progress.total)} of ${progress.total} blocks…`
  }, [progress])

  return (
    <div className="translate-overlay" onMouseDown={onClose}>
      <section
        className="translate-panel"
        aria-label="Translate"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="translate-head">
          <span className="translate-title">
            <Icon name="languages" size={16} />
            <strong>Translate</strong>
          </span>
          <button className="icon-btn" onClick={onClose} title="Close translator" aria-label="Close translator">
            <Icon name="close" size={14} />
          </button>
        </header>

        <label className="translate-language">
          <span>Translate into</span>
          <select value={targetLanguage} onChange={(event) => onTargetLanguageChange(event.target.value)}>
            {LANGUAGES.map((language) => (
              <option key={language.code} value={language.code}>
                {language.name}
              </option>
            ))}
          </select>
        </label>

        <div className="translate-page-row">
          <div>
            <strong>{pageIsTranslated ? 'This page is translated' : 'Whole page'}</strong>
            <small>
              {pageIsTranslated
                ? `Showing ${languageName(translated?.target || targetLanguage)} · ${translated?.count || 0} blocks`
                : 'Translate every readable text block in place, keeping links and layout.'}
            </small>
          </div>
          <button
            className={`primary-btn small ${pageIsTranslated ? 'secondary-mode' : ''}`}
            onClick={() => void translatePageAction()}
            disabled={pageBusy || !tab}
          >
            {pageBusy ? (
              <>
                <span className="button-spinner" /> {progressLabel}
              </>
            ) : pageIsTranslated ? (
              <>
                <Icon name={translationOutdated ? 'reload' : 'close'} size={13} />
                {translationOutdated ? 'Update translation' : 'Show original'}
              </>
            ) : (
              <>
                <Icon name="languages" size={13} /> Translate page
              </>
            )}
          </button>
        </div>

        <div className="translate-divider">
          <span>Selected text</span>
        </div>

        <textarea
          ref={selectionRef}
          className="translate-input"
          value={selection}
          onChange={(event) => setSelection(event.target.value)}
          placeholder="Select text on the page, or paste text here to translate it."
          rows={4}
        />

        <div className="translate-selection-actions">
          <button className="text-btn" onClick={() => void focusSelection()}>
            <Icon name="copy" size={12} /> Use page selection
          </button>
          <button className="primary-btn small" onClick={() => void translateSelection()} disabled={selectionBusy}>
            {selectionBusy ? (
              <>
                <span className="button-spinner" /> Translating…
              </>
            ) : (
              <>
                <Icon name="languages" size={13} /> Translate selection
              </>
            )}
          </button>
        </div>

        {selectionResult && (
          <div className="translate-result">
            <div className="translate-result-head">
              <span>
                {selectionResult.source !== 'auto' ? `${languageName(selectionResult.source)} → ` : ''}
                {languageName(targetLanguage)}
              </span>
              <button className="text-btn" onClick={() => void copyResult()}>
                <Icon name={copied ? 'check' : 'copy'} size={12} /> {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p>{selectionResult.text}</p>
          </div>
        )}

        {error && <div className="translate-error">{error}</div>}

        <p className="translate-note">
          Translation requests go directly to Google Translate. Ariadne does not store the translated text.
        </p>
      </section>
    </div>
  )
}
