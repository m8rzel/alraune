// Einstellungen › Live-Seiten: ob Seiten Daten in Connectors und über Internet-Adressen ohne Nachfrage ändern dürfen.
// Standard: jede Änderung bestätigen. „Ohne Nachfrage“ wirkt erst mit dem Häkchen im Zustimmungsdialog einer Seite;
// in Projekten einer Organisation muss zusätzlich deren Richtlinie es erlauben (shared/live-write.ts).
import { useState } from 'react'
import type { LiveWriteSetting } from '@shared/live-write'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { Radio, RadioGroup } from '../controls'
import { t } from '@shared/i18n'

const OPTIONS: [LiveWriteSetting, string, string][] = [
  ['confirm', 'Confirm changes every time', 'Before every change the app shows what will be sent.'],
  ['auto', 'Allow without asking', 'When you approve a page you can tick that it may make changes without asking – for example a ticket overview that files new tickets itself. Pages allowed this way earlier apply again.']
]

export function LiveWritesSetting() {
  const s = useApi('hub.runtime.writeSetting', [])
  const [busy, setBusy] = useState(false)
  const current = s.data ?? 'confirm'
  const pick = async (v: LiveWriteSetting) => {
    if (busy || v === current) return
    setBusy(true)
    if ((await act('hub.runtime.setWriteSetting', v)) !== undefined) s.reload()
    setBusy(false)
  }
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft pt-2 pb-4">
      <span className="flex min-w-0 flex-col">
        <span className="text-[14px] font-medium">{t('Changes by live pages')}</span>
        <span className="text-[13px] leading-normal text-muted">
          {t('Applies to your connectors’ writing tools and to sending to internet addresses. In an organization’s projects its policy applies too – it can only make this stricter. Every call is in the page’s log.')}
        </span>
      </span>
      <RadioGroup label={t('Changes by live pages')} className="flex flex-col gap-2">
        {OPTIONS.map(([id, label, hint]) => (
          <label key={id} className={cx('flex items-start gap-2 text-[13.5px]', busy ? 'text-muted' : 'cursor-pointer')}>
            <Radio checked={current === id} onSelect={() => void pick(id)} label={t(label)} className="mt-0.5" />
            <span className="flex min-w-0 flex-col">
              <span>{t(label)}</span>
              <span className="text-[12.5px] leading-snug text-muted">{t(hint)}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </div>
  )
}
