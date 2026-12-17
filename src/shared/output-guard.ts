const MIN_REPEAT_LENGTH = 24
const MAX_REPEAT_LENGTH = 2000

export function trimRepetition(value: string): string {
  const text = String(value || '')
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

  const lines = text.split('\n')
  const output: string[] = []
  for (const line of lines) {
    if (line.trim() && output[output.length - 1]?.trim() === line.trim()) {
      return output.join('\n').trimEnd()
    }
    output.push(line)
  }
  return text
}

export function isGarbageAssistantText(value: string): boolean {
  const text = String(value || '').trim()
  if (!text) return true
  if (!/[a-z0-9]/i.test(text)) return true
  return /^(?:[{}\[\](),:;"'`<>|\\/\s.-]+)$/.test(text)
}
