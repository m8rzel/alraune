// "Move the scheduled tasks along?" when a project changes its computer: a task keeps its computer unless the user says otherwise.
import type { HostedTask, ScheduleDevice } from '@shared/api/hub'
import { t, tn } from '@shared/i18n'
import { choiceDialog } from '../components/controls'
import { invoke } from './api'

/** Tasks of a project on one computer that would pause without it */
export const projectSchedules = (devices: ScheduleDevice[] | undefined, projectId: string, deviceId: string): HostedTask[] =>
  devices?.find((d) => d.id === deviceId)?.tasks.filter((x) => x.projectId === projectId && x.enabled) ?? []

/** Before a project is fetched from another computer; no question without tasks there. null = the user called it off */
export async function askMoveSchedules(projectId: string, from: string | null | undefined): Promise<boolean | null> {
  const devices = await invoke('hub.schedules.devices').catch(() => [])
  const there = devices.find((d) => d.name === from && d.state === 'ready')
  const count = there ? projectSchedules(devices, projectId, there.id).length : 0
  if (!there || !count) return false
  return choiceDialog(t('Otherwise paused on {device} until the project is back there.', { device: there.name }), {
    title: tn(count, 'Move the scheduled task along?', 'Move {count} scheduled tasks along?'),
    confirmLabel: t('Move along'),
    cancelLabel: t('Leave there')
  })
}
