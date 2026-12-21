import type { LocationCheck } from '@shared/api/locations'
import { Pill } from '../ui'
import { agoShort } from '../../lib/format'
import { t } from '@shared/i18n'

/** Kurzer Status der letzten Prüfung für die Zeile im Kontext-Tab. */
export function CheckResultBadge({ check }: { check: LocationCheck }) {
  const title = t('{detail} · checked {time}', { detail: check.detail ?? (check.ok ? t('Ready') : t('Not ready')), time: agoShort(check.checkedAt) })
  return (
    <span title={title}>
      {check.ok ? <Pill bg="var(--c-ok-bg)" fg="var(--c-ok)">{t('ready')}</Pill> : <Pill bg="var(--c-danger-bg2)" fg="var(--c-danger)">{check.reachable ? t('incomplete') : t('unreachable')}</Pill>}
    </span>
  )
}
