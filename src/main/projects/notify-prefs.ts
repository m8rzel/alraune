// Mitteilungen je Projekt: welche System-Mitteilungen ein Projekt auslöst. Ohne Eintrag gilt alles an.
import type { ProjectNotifyPrefs } from '@shared/api/project-tools'
import { getRepo } from '../context'
import { t } from '@shared/i18n'

const KEY = 'notify.projects'
export const NOTIFY_DEFAULTS: ProjectNotifyPrefs = { decisions: true, finished: true, failed: true, reminders: true, coordinatorAuto: true }

function all(): Record<string, Partial<ProjectNotifyPrefs>> {
  const v = getRepo().getSetting<Record<string, Partial<ProjectNotifyPrefs>>>(KEY, {})
  return v && typeof v === 'object' ? v : {}
}

export function getNotifyPrefs(projectId: string): ProjectNotifyPrefs {
  const p = all()[projectId] ?? {}
  return {
    decisions: p.decisions !== false,
    finished: p.finished !== false,
    failed: p.failed !== false,
    reminders: p.reminders !== false,
    coordinatorAuto: p.coordinatorAuto !== false
  }
}

export function setNotifyPrefs(projectId: string, patch: Partial<ProjectNotifyPrefs>): ProjectNotifyPrefs {
  if (!getRepo().getProject(projectId)) throw new Error(t('Project not found'))
  const next = { ...getNotifyPrefs(projectId) }
  for (const k of Object.keys(NOTIFY_DEFAULTS) as (keyof ProjectNotifyPrefs)[]) if (typeof patch?.[k] === 'boolean') next[k] = patch[k] as boolean
  const map = all()
  // Nur Abweichungen speichern; ganz an = kein Eintrag
  if (Object.values(next).every(Boolean)) delete map[projectId]
  else map[projectId] = next
  getRepo().setSetting(KEY, map)
  return next
}
