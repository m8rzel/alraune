// Another computer of the user in a selection: can it be used right now, and if not, why.
import { PRODUCT_NAME } from '@shared/brand'
import { SCHEDULE_HERE, type ScheduleDevice } from '@shared/api/hub'
import { t } from '@shared/i18n'
import type { SelectOption } from './controls'

type DeviceState = Pick<ScheduleDevice, 'id' | 'name' | 'state'>

/** Why nothing can be changed on a computer right now; null = it can */
export function locked(d: DeviceState): string | null {
  if (d.state === 'offline') return t('{device} isn’t reachable right now', { device: d.name })
  if (d.state === 'outdated') return t('{product} on {device} is too old for this. Please update it there.', { product: PRODUCT_NAME, device: d.name })
  if (d.state === 'off') return t('Control by other computers is turned off on {device}.', { device: d.name })
  return null
}

function StateDot({ device }: { device: DeviceState }) {
  return <span className="h-[7px] w-[7px] rounded-full" style={{ background: device.state === 'ready' ? 'var(--c-ok)' : device.state === 'offline' ? 'var(--c-line3)' : 'var(--c-warn)' }} />
}

/** Options for a Select; `keep` stays selectable although it is locked */
export const deviceOptions = (devices: DeviceState[], keep?: string): SelectOption[] =>
  devices.map((d) => ({
    value: d.id,
    label: d.name,
    icon: <StateDot device={d} />,
    description: locked(d) ?? (d.id === SCHEDULE_HERE ? t('This computer') : t('Online')),
    disabled: d.id === keep ? undefined : (locked(d) ?? undefined)
  }))
