// When Runa may look on her own (pure, local time).
import type { RunaSettings } from '@shared/api/runa'

export function withinHours(s: Pick<RunaSettings, 'fromHour' | 'toHour'>, at: Date): boolean {
  const h = at.getHours()
  if (s.fromHour === s.toHour) return true
  return s.fromHour < s.toHour ? h >= s.fromHour && h < s.toHour : h >= s.fromHour || h < s.toHour
}

/** Next heartbeat: one interval on, or the start of her hours if that falls into the quiet time. */
export function nextBeat(s: Pick<RunaSettings, 'fromHour' | 'toHour' | 'intervalMinutes'>, last: Date): Date {
  const next = new Date(last.getTime() + s.intervalMinutes * 60_000)
  if (withinHours(s, next)) return next
  const start = new Date(next)
  start.setHours(s.fromHour, 0, 0, 0)
  if (start < next) start.setDate(start.getDate() + 1)
  return start
}

export function dayStart(at: Date): Date {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d
}
