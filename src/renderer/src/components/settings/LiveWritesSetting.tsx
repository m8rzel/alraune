// Einstellungen › Live-Seiten: ob Seiten Daten in Connectors und über Internet-Adressen ohne Nachfrage ändern dürfen.
// Standard: jede Änderung bestätigen. „Ohne Nachfrage“ wirkt erst mit dem Häkchen im Zustimmungsdialog einer Seite;
// in Projekten einer Organisation muss zusätzlich deren Richtlinie es erlauben (shared/live-write.ts).
import { useState } from 'react'
import type { LiveWriteSetting } from '@shared/live-write'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { Radio, RadioGroup } from '../controls'

const OPTIONS: [LiveWriteSetting, string, string][] = [
  ['confirm', 'Änderungen jedes Mal bestätigen', 'Vor jeder Änderung zeigt die App, was geschickt wird.'],
  ['auto', 'Ohne Nachfrage erlauben', 'Beim Zustimmen zu einer Seite kannst du ankreuzen, dass sie ohne Rückfrage ändern darf – etwa eine Ticket-Übersicht, die neue Tickets selbst einsortiert. Früher so erlaubte Seiten gelten dann wieder.']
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
        <span className="text-[14px] font-medium">Änderungen durch Live-Seiten</span>
        <span className="text-[13px] leading-normal text-muted">
          Gilt für schreibende Werkzeuge deiner Connectors und für Senden an Internet-Adressen. In Projekten einer Organisation gilt zusätzlich deren Richtlinie – sie kann es nur strenger machen. Jeder Aufruf steht im
          Protokoll der Seite.
        </span>
      </span>
      <RadioGroup label="Änderungen durch Live-Seiten" className="flex flex-col gap-2">
        {OPTIONS.map(([id, label, hint]) => (
          <label key={id} className={cx('flex items-start gap-2 text-[13.5px]', busy ? 'text-muted' : 'cursor-pointer')}>
            <Radio checked={current === id} onSelect={() => void pick(id)} label={label} className="mt-0.5" />
            <span className="flex min-w-0 flex-col">
              <span>{label}</span>
              <span className="text-[12.5px] leading-snug text-muted">{hint}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </div>
  )
}
