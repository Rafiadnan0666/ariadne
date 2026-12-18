const MIN_REPEAT_LENGTH = 12
const MAX_REPEAT_LENGTH = 2000

function trimRepeatedSuffixPhrases(text: string): string {
  const maxPattern = Math.min(MAX_REPEAT_LENGTH, Math.floor(text.length / 2))
  for (let size = maxPattern; size >= MIN_REPEAT_LENGTH; size -= 1) {
    const first = text.slice(-size * 2, -size)
    if (first === text.slice(-size)) {
      let runStart = text.length - size
      while (
        runStart - size >= 0 &&
        text.slice(runStart - size, runStart) === text.slice(text.length - size)
      ) {
        runStart -= size
      }
      return text.slice(0, runStart + size).trimEnd()
    }
  }
  return text
}

function trimRepeatedLineBlocks(value: string): string {
  let lines = value.split('\n')
  let changed = true
  while (changed) {
    changed = false
    const maxBlock = Math.min(24, Math.floor(lines.length / 2))
    for (let size = maxBlock; size >= 1; size -= 1) {
      const start = lines.length - size * 2
      if (start < 0) continue
      const previous = lines.slice(start, start + size).join('\n').trim()
      const last = lines.slice(start + size).join('\n').trim()
      if (last.length < MIN_REPEAT_LENGTH || previous !== last) continue
      let runStart = lines.length - size
      while (
        runStart - size >= 0 &&
        lines.slice(runStart - size, runStart).join('\n').trim() === last
      ) {
        runStart -= size
      }
      lines = lines.slice(0, runStart + size)
      while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop()
      changed = true
      break
    }
  }

  // Collapse runaway identical lines anywhere in the answer without throwing
  // away useful content that follows them. Long lines repeated twice are
  // almost always a generation loop; short lines only collapse after 3+.
  const output: string[] = []
  let sameRun = 0
  let previousTrimmed = ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed && trimmed === previousTrimmed) {
      sameRun += 1
      const limit = trimmed.length >= 40 ? 1 : 2
      if (sameRun > limit) continue
    } else {
      previousTrimmed = trimmed
      sameRun = 0
    }
    output.push(line)
  }
  return output.join('\n')
}

function trimRepeatedParagraphs(value: string): string {
  if (value.length < 40 || !/\n\s*\n/.test(value)) return value
  const paragraphs = value.split(/\n\s*\n/)
  if (paragraphs.length < 2) return value
  const output: string[] = []
  let removed = false
  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim()
    const previous = output.length > 0 ? output[output.length - 1].trim() : ''
    if (trimmed && trimmed.length >= MIN_REPEAT_LENGTH && trimmed === previous) {
      removed = true
      continue
    }
    output.push(paragraph)
  }
  return removed ? output.join('\n\n') : value
}

export function trimRepetition(value: string): string {
  let text = String(value || '')
  if (!text) return text

  // 1. Repeated suffix chunks (the classic "same sentence/paragraph on loop").
  text = trimRepeatedSuffixPhrases(text)

  // 2. The same sentence repeated back-to-back, even with short sentences that
  // are below the suffix-chunk threshold.
  text = text.replace(/([^\n.!?]{12,}[.!?])(?:\s*\1)+/gi, '$1').trimEnd()

  // 3. Repeated line blocks/paragraphs, then any new suffix loop they expose.
  text = trimRepeatedLineBlocks(text)
  text = trimRepeatedParagraphs(text)
  text = trimRepeatedSuffixPhrases(text)
  return text
}

export function isGarbageAssistantText(value: string): boolean {
  const text = String(value || '').trim()
  if (!text) return true
  if (!/[a-z0-9]/i.test(text)) return true
  if (/^(?:[{}\[\](),:;"'`<>|\\/\s.-]+)$/.test(text)) return true
  if (/(.)\1{23,}/.test(text)) return true

  // Low-entropy output that is just a short token repeated over and over.
  if (text.length >= 40) {
    const compact = text.replace(/\s+/g, ' ').trim()
    const maxUnit = Math.min(80, Math.floor(compact.length / 4))
    for (let size = 1; size <= maxUnit; size += 1) {
      if (compact.length % size !== 0) continue
      const unit = compact.slice(0, size)
      const repeats = compact.length / size
      if (repeats >= 4 && compact === unit.repeat(repeats)) {
        return true
      }
    }
  }
  return false
}
