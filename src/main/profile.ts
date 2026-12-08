import { app } from 'electron'
import * as path from 'path'

/**
 * Allow an isolated profile for tests, demos and portable installs.
 * Must run before any module that reads app.getPath('userData'). Import this
 * module as the first import in the main entry point so electron-store and the
 * AI registry resolve the isolated directory too.
 */
if (process.env.ARIADNE_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.ARIADNE_USER_DATA))
  } catch (error) {
    console.error('[Ariadne] Could not set the isolated userData path:', error)
  }
}
