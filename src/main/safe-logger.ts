const swallowPipeError = (err: NodeJS.ErrnoException): void => {
  if (!err || err.code === 'EPIPE' || err.code === 'ENOTCONN' || err.code === 'ERR_STREAM_DESTROYED') return
}

process.stdout?.on?.('error', swallowPipeError)
process.stderr?.on?.('error', swallowPipeError)

function safeLog(level: 'log' | 'warn' | 'error', ...args: unknown[]): void {
  try {
    const stream = level === 'error' ? process.stderr : process.stdout
    if (stream && !stream.destroyed && !stream.writableEnded && stream.writable) {
      console[level](...args)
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