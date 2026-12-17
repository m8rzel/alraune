import type { LocationCheck } from '@shared/api/locations'
import { Pill } from '../ui'
import { agoShort, ld } from '../../lib/format'

/** Kurzer Status der letzten Prüfung für die Zeile im Kontext-Tab. */
export function CheckResultBadge({ check }: { check: LocationCheck }) {
  const title = `${check.detail ?? (check.ok ? 'Bereit' : 'Nicht bereit')} · geprüft ${agoShort(check.checkedAt)}`
  return (
    <span title={title}>
      {check.ok ? <Pill bg={ld('#EEF6EF', 'rgba(124,195,154,0.15)')} fg={ld('#2F6B3A', '#8FD0AB')}>bereit</Pill> : <Pill bg={ld('#FDF1EF', 'rgba(229,134,122,0.16)')} fg={ld('#A33A31', '#E5867A')}>{check.reachable ? 'unvollständig' : 'nicht erreichbar'}</Pill>}
    </span>
  )
}
