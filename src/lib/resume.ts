import type { ResumePoint, Season } from '@/types'

export function parseResumeTime(text: string): number | null {
  const match = /^(\d+):([0-5]\d)$/.exec(text.trim())
  if (!match) return null
  const seconds = Number(match[1]) * 60 + Number(match[2])
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null
}

export function formatResumeTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function validResumePoint(point: ResumePoint): boolean {
  return Number.isSafeInteger(point.episode) && point.episode > 0 &&
    Number.isSafeInteger(point.seconds) && point.seconds > 0
}

export function clearCompletedResume(season: Season, watched: number, status: Season['status'], at: number): Partial<Season> {
  return season.resume && (season.resume.episode <= watched || status === 'done' || status === 'dropped')
    ? { resume: null, resumeAt: Math.max(at, season.resumeAt ?? 0) }
    : {}
}
