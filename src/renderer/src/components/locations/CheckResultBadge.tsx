import type { LocationCheck } from '@shared/api/locations'
import { Pill } from '../ui'
import { agoShort } from '../../lib/format'

/** Kurzer Status der letzten Prüfung für die Zeile im Kontext-Tab. */
export function CheckResultBadge({ check }: { check: LocationCheck }) {
  const title = `${check.detail ?? (check.ok ? 'Bereit' : 'Nicht bereit')} · geprüft ${agoShort(check.checkedAt)}`
  return (
    <span title={title}>
      {check.ok ? <Pill bg="var(--c-ok-bg)" fg="var(--c-ok)">bereit</Pill> : <Pill bg="var(--c-danger-bg2)" fg="var(--c-danger)">{check.reachable ? 'unvollständig' : 'nicht erreichbar'}</Pill>}
    </span>
  )
}
