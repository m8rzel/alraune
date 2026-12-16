import type { LocationCheck } from '@shared/api/locations'
import { Pill } from '../ui'
import { agoShort } from '../../lib/format'

/** Kurzer Status der letzten Prüfung für die Zeile im Kontext-Tab. */
export function CheckResultBadge({ check }: { check: LocationCheck }) {
  const title = `${check.detail ?? (check.ok ? 'Bereit' : 'Nicht bereit')} · geprüft ${agoShort(check.checkedAt)}`
  return (
    <span title={title}>
      {check.ok ? <Pill bg="#EEF6EF" fg="#2F6B3A">bereit</Pill> : <Pill bg="#FDF1EF" fg="#A33A31">{check.reachable ? 'unvollständig' : 'nicht erreichbar'}</Pill>}
    </span>
  )
}
