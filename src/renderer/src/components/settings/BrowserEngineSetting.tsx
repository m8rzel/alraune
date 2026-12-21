// Einstellungen › Rechte › Browser für Tests: welcher Browser die Browser-Werkzeuge der Agenten bedient.
// Eingebaut (Standard), Chrome mit eigenem Alraune-Profil oder das laufende Chrome des Nutzers. Projekte mit
// „Netzwerk: ablehnen“ nutzen immer den eingebauten Browser (src/main/browser/router.ts).
import { useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import { CHROME_INSPECT_URL as INSPECT_URL, type BrowserEngine } from '@shared/browser-engine'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Checkbox, Radio, RadioGroup } from '../controls'
import { Button } from '../ui'
import { ChromeExtensionSetting } from './ChromeExtensionSetting'

const OPTIONS: [BrowserEngine, string, string][] = [
  ['builtin', 'Eingebaut', `Ein eigenes ${PRODUCT_NAME}-Fenster je Thread, getrennt von deinen anderen Browsern. Anmeldungen gelten nur dort.`],
  [
    'chrome-profile',
    `Chrome mit ${PRODUCT_NAME}-Profil`,
    `${PRODUCT_NAME} startet Google Chrome mit einem eigenen Profil. Du meldest dich dort einmal an, die Anmeldungen bleiben – dein normales Chrome bleibt unberührt.`
  ],
  [
    'chrome-user',
    'Mein Chrome',
    `${PRODUCT_NAME} verbindet sich mit deinem laufenden Chrome und öffnet dort eigene Fenster. Deine anderen Tabs liest und schließt ${PRODUCT_NAME} nicht.`
  ]
]

export function BrowserEngineSetting() {
  const s = useApi('browser.engine', [])
  const [busy, setBusy] = useState(false)
  const current = s.data?.engine ?? 'builtin'
  const chromeInstalled = s.data?.chromeInstalled ?? true
  const pick = async (v: BrowserEngine) => {
    if (busy || v === current) return
    if (v !== 'builtin' && !chromeInstalled) return
    setBusy(true)
    if ((await act('browser.setEngine', v)) !== undefined) s.reload()
    setBusy(false)
  }
  const overlay = s.data?.overlay ?? true
  const toggleOverlay = async (on: boolean) => {
    if (busy) return
    setBusy(true)
    if ((await act('browser.setOverlay', on)) !== undefined) s.reload()
    setBusy(false)
  }
  const openInspect = async () => {
    const ok = await act('browser.openChromeInspect')
    if (ok) return
    try {
      await navigator.clipboard.writeText(INSPECT_URL)
      toast.info(`Chrome ließ sich nicht öffnen. Adresse kopiert: ${INSPECT_URL}`)
    } catch {
      toast.info(`Bitte in Chrome öffnen: ${INSPECT_URL}`)
    }
  }
  return (
    <div className="flex flex-col gap-2 border-t border-line-soft pt-4" data-testid="browser-engine-setting">
      <span className="flex min-w-0 flex-col">
        <span className="text-[14px] font-medium">Browser für Tests</span>
        <span className="text-[13px] leading-normal text-muted">
          Womit Agenten Websites öffnen, lesen und bedienen. Website-Erlaubnisse und Rückfragen gelten in jedem Browser gleich. Projekte mit „Netzwerk: ablehnen“ nutzen immer den eingebauten Browser. Ein Wechsel
          schließt offene Browser-Fenster der Agenten.
        </span>
      </span>
      <RadioGroup label="Browser für Tests" className="flex flex-col gap-2">
        {OPTIONS.map(([id, label, hint]) => {
          const unavailable = id !== 'builtin' && !chromeInstalled
          return (
            <label key={id} className={cx('flex items-start gap-2 text-[13.5px]', busy || unavailable ? 'text-muted' : 'cursor-pointer')}>
              <Radio checked={current === id} onSelect={() => void pick(id)} label={label} className="mt-0.5" />
              <span className="flex min-w-0 flex-col">
                <span>
                  {label}
                  {unavailable && <span className="ml-1.5 text-[12px] text-muted">(Google Chrome nicht gefunden)</span>}
                </span>
                <span className="text-[12.5px] leading-snug text-muted">{hint}</span>
              </span>
            </label>
          )
        })}
      </RadioGroup>
      {current === 'chrome-user' && (
        <div className="ml-6 flex flex-col gap-2 rounded-[9px] border border-line3 bg-surface px-3 py-2.5 text-[12.5px] leading-snug">
          <span>
            <span className="font-medium">Wichtig:</span> {PRODUCT_NAME} kann dann alle Anmeldungen dieses Chrome-Profils nutzen – auf jeder Website, die du erlaubst.
          </span>
          <span className="text-muted">
            Einmalig einrichten (Chrome 144 oder neuer): in Chrome <span className="font-mono">{INSPECT_URL}</span> öffnen und „Remote debugging“ einschalten. Beim ersten Zugriff fragt Chrome, ob {PRODUCT_NAME}{' '}
            zugreifen darf.
          </span>
          <span>
            <Button size="sm" onClick={() => void openInspect()} disabled={!chromeInstalled}>
              In Chrome öffnen
            </Button>
          </span>
        </div>
      )}
      <label className={cx('mt-1 flex items-start gap-2 text-[13.5px]', busy ? 'text-muted' : 'cursor-pointer')}>
        <Checkbox className="mt-[3px]" checked={overlay} disabled={busy} onChange={(v) => void toggleOverlay(v)} />
        <span className="flex min-w-0 flex-col">
          <span>Cursor und Status anzeigen</span>
          <span className="text-[12.5px] leading-snug text-muted">
            In der gesteuerten Seite zeigt ein blauer Cursor, wohin der Agent klickt und tippt, und eine Leiste, was er gerade tut. Der Agent selbst sieht davon nichts. Aus: keine Verzögerung durch die Animation.
          </span>
        </span>
      </label>
      <ChromeExtensionSetting chromeInstalled={chromeInstalled} />
    </div>
  )
}
