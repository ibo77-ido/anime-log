import { useCallback, useEffect, useState } from 'react'

export type ThemeMode = 'auto' | 'light' | 'dark'

const KEY = 'anime-log-theme'

export const THEME_LABEL: Record<ThemeMode, string> = {
  auto: '跟随系统',
  light: '浅色',
  dark: '深色',
}

export const THEME_ICON: Record<ThemeMode, string> = {
  auto: '◐',
  light: '☀',
  dark: '☾',
}

function readMode(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'auto'
  } catch {
    return 'auto'
  }
}

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(readMode)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const resolved = mode === 'auto' ? (mq.matches ? 'dark' : 'light') : mode
      document.documentElement.dataset.theme = resolved
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [mode])

  useEffect(() => {
    try {
      localStorage.setItem(KEY, mode)
    } catch {
      /* 隐私模式下写不进去也无所谓 */
    }
  }, [mode])

  const cycle = useCallback(() => {
    setMode((m) => (m === 'auto' ? 'light' : m === 'light' ? 'dark' : 'auto'))
  }, [])

  return { mode, cycle, setMode }
}
