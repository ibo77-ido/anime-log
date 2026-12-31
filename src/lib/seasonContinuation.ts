import { readPref, writePref } from './prefs'

const key = 'anime-log-season-continuation'

export function manualContinuation() {
  return readPref<'auto' | 'manual'>(key, 'auto', ['auto', 'manual']) === 'manual'
}

export function setManualContinuation(enabled: boolean) {
  writePref(key, enabled ? 'manual' : 'auto')
  return manualContinuation() === enabled
}
