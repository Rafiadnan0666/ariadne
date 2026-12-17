import { isGarbageAssistantText, trimRepetition } from '../../shared/output-guard'

export { trimRepetition }

export const GARBAGE_REPLY_FALLBACK =
  'I could not produce a readable response. Please try again or choose a different model.'

export function cleanAssistantText(value: string, fallback = GARBAGE_REPLY_FALLBACK): string {
  const cleaned = trimRepetition(String(value || '')).trim()
  return isGarbageAssistantText(cleaned) ? fallback : cleaned
}

export function createStreamGuard(): { push: (chunk: string) => string; reset: () => void } {
  let emitted = ''
  let stopped = false

  return {
    push(chunk: string): string {
      if (stopped || !chunk) return ''
      const candidate = emitted + chunk
      const cleaned = trimRepetition(candidate)
      if (cleaned.length < candidate.length) stopped = true
      const delta = cleaned.slice(emitted.length)
      emitted = cleaned
      return delta
    },
    reset(): void {
      emitted = ''
      stopped = false
    },
  }
}
