const swallowPipeError = (err: NodeJS.ErrnoException): void => {
  if (!err || err.code === 'EPIPE' || err.code === 'ENOTCONN' || err.code === 'ERR_STREAM_DESTROYED') return
}

process.stdout?.on?.('error', swallowPipeError)
process.stderr?.on?.('error', swallowPipeError)

/** One-line `message (CODE)` for any thrown value, digging through AggregateError causes. */
export function describeError(error: unknown): string {
  const err = error as { message?: unknown; code?: unknown; cause?: { code?: unknown; errors?: Array<{ code?: unknown }> } } | null
  const nested = err?.cause?.errors?.[0]?.code ?? err?.cause?.code
  const code = typeof nested === 'string' ? nested : typeof err?.code === 'string' ? err.code : undefined
  const message = error instanceof Error ? error.message : String(error)
  return code ? `${message} (${code})` : message
}

function flattenArg(arg: unknown): unknown {
  return arg instanceof Error ? describeError(arg) : arg
}

function safeLog(level: 'log' | 'warn' | 'error', ...args: unknown[]): void {
  try {
    const stream = level === 'error' ? process.stderr : process.stdout
    if (stream && !stream.destroyed && !stream.writableEnded && stream.writable) {
      console[level](...args.map(flattenArg))
    }
  } catch {
    // Ignore EPIPE, ENOTCONN, etc. when stdout/stderr is closed
  }
}

export const log = {
  log: (...args: unknown[]) => safeLog('log', ...args),
  warn: (...args: unknown[]) => safeLog('warn', ...args),
  error: (...args: unknown[]) => safeLog('error', ...args),
}