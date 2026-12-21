// Einstellungen › Rechte › Browser für Tests: welcher Browser die Browser-Werkzeuge der Agenten bedient.
// Eingebaut (Standard), eigenes Test-Chrome mit Alraune-Profil (Chrome for Testing, getrennt vom Chrome des Nutzers)
// oder das laufende Chrome des Nutzers. Projekte mit
// „Netzwerk: ablehnen“ nutzen immer den eingebauten Browser (src/main/browser/router.ts).
import { useEffect, useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import { CHROME_INSPECT_URL as INSPECT_URL, TEST_CHROME_IDLE_CHOICES, type BrowserEngine, type TestChromeStatus } from '@shared/browser-engine'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Checkbox, Radio, RadioGroup, Select } from '../controls'
import { Button } from '../ui'
import { ChromeExtensionSetting } from './ChromeExtensionSetting'

const OPTIONS: [BrowserEngine, string, string][] = [
  ['builtin', 'Eingebaut', `Ein eigenes ${PRODUCT_NAME}-Fenster je Thread, getrennt von deinen anderen Browsern. Anmeldungen gelten nur dort.`],
  [
    'chrome-profile',
    `Chrome mit ${PRODUCT_NAME}-Profil`,
    `Eigenes Test-Chrome, getrennt von deinem Chrome: ${PRODUCT_NAME} lädt dafür einmalig „Chrome for Testing“ von Google (ca. 200 MB) – ein eigenes Programm mit eigenem Symbol im Dock. Du meldest dich dort einmal an, die Anmeldungen bleiben. Dein Chrome und deine Profile bleiben unberührt.`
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
  const testChrome: TestChromeStatus = s.data?.testChrome ?? { state: 'missing' }
  const idleMinutes = s.data?.testChromeIdleMinutes ?? 10
  const isUnavailable = (id: BrowserEngine) => (id === 'chrome-user' && !chromeInstalled) || (id === 'chrome-profile' && testChrome.state === 'unsupported')
  // Fortschritt abfragen: jede Sekunde beim Laden, sonst alle 5 s (ein Werkzeug kann den Download jederzeit starten)
  const reload = s.reload
  const polling = current === 'chrome-profile' && testChrome.state !== 'ready' && testChrome.state !== 'unsupported'
  useEffect(() => {
    if (!polling) return
    const t = setInterval(reload, testChrome.state === 'downloading' ? 1000 : 5000)
    return () => clearInterval(t)
  }, [polling, testChrome.state, reload])
  const retryDownload = async () => {
    if ((await act('browser.installTestChrome')) !== undefined) s.reload()
  }
  const setIdle = async (v: string) => {
    if ((await act('browser.setTestChromeIdle', Number(v))) !== undefined) s.reload()
  }
  const pick = async (v: BrowserEngine) => {
    if (busy || v === current) return
    if (isUnavailable(v)) return
    setBusy(true)
    if ((await act('browser.setEngine', v)) !== undefined) s.reload()
    setBusy(false)
  }
  const windowPerThread = s.data?.chromeWindowPerThread ?? false
  const toggleWindowPerThread = async (on: boolean) => {
    if (busy) return
    setBusy(true)
    if ((await act('browser.setChromeWindowPerThread', on)) !== undefined) s.reload()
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
          const unavailable = isUnavailable(id)
          return (
            <label key={id} className={cx('flex items-start gap-2 text-[13.5px]', busy || unavailable ? 'text-muted' : 'cursor-pointer')}>
              <Radio checked={current === id} onSelect={() => void pick(id)} label={label} className="mt-0.5" />
              <span className="flex min-w-0 flex-col">
                <span>
                  {label}
                  {unavailable && (
                    <span className="ml-1.5 text-[12px] text-muted">{id === 'chrome-user' ? '(Google Chrome nicht gefunden)' : '(auf diesem System nicht verfügbar)'}</span>
                  )}
                </span>
                <span className="text-[12.5px] leading-snug text-muted">{hint}</span>
              </span>
            </label>
          )
        })}
      </RadioGroup>
      {current === 'chrome-profile' && (
        <div className="ml-6 flex flex-col gap-2 rounded-[9px] border border-line3 bg-surface px-3 py-2.5 text-[12.5px] leading-snug" data-testid="test-chrome-status">
          <span>
            {testChrome.state === 'ready' && <>Test-Chrome ist bereit{testChrome.version ? ` (Version ${testChrome.version})` : ''}.</>}
            {testChrome.state === 'missing' && <>Test-Chrome ist noch nicht geladen – das passiert beim ersten Browser-Werkzeug von selbst.</>}
            {testChrome.state === 'downloading' && (
              <>
                Test-Chrome wird geladen{testChrome.version ? ` (Version ${testChrome.version})` : ''} … {Math.round((testChrome.progress ?? 0) * 100)} %
              </>
            )}
            {testChrome.state === 'error' && (
              <>
                <span className="font-medium">Laden fehlgeschlagen:</span> {testChrome.error}
              </>
            )}
            {testChrome.state === 'unsupported' && <>Chrome for Testing gibt es für dieses System nicht. Bitte „Eingebaut“ wählen.</>}
          </span>
          {testChrome.state === 'downloading' && (
            <span className="h-1.5 w-full overflow-hidden rounded-full bg-line-soft">
              <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round((testChrome.progress ?? 0) * 100)}%` }} />
            </span>
          )}
          {(testChrome.state === 'error' || testChrome.state === 'missing') && (
            <span>
              <Button size="sm" onClick={() => void retryDownload()}>
                {testChrome.state === 'error' ? 'Erneut laden' : 'Jetzt laden'}
              </Button>
            </span>
          )}
          <span className="flex flex-wrap items-center gap-2 text-muted">
            Beenden nach
            <Select
              size="sm"
              label="Test-Chrome beenden nach"
              value={String(idleMinutes)}
              onChange={(v) => void setIdle(v)}
              options={(TEST_CHROME_IDLE_CHOICES as readonly number[]).concat(TEST_CHROME_IDLE_CHOICES.includes(idleMinutes as never) ? [] : [idleMinutes]).map((m) => ({ value: String(m), label: `${m} Min.` }))}
            />
            ohne Browser-Werkzeug. Beim Beenden von {PRODUCT_NAME} wird es immer geschlossen.
          </span>
        </div>
      )}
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
      {current !== 'builtin' && (
        <label className={cx('mt-1 flex items-start gap-2 text-[13.5px]', busy ? 'text-muted' : 'cursor-pointer')}>
          <Checkbox className="mt-[3px]" checked={windowPerThread} disabled={busy} onChange={(v) => void toggleWindowPerThread(v)} />
          <span className="flex min-w-0 flex-col">
            <span>Eigenes Fenster je Thread</span>
            <span className="text-[12.5px] leading-snug text-muted">
              Aus (Standard): Agenten öffnen einen Tab im Hintergrund in deinem vorderen Chrome-Fenster, in der Tab-Gruppe „{PRODUCT_NAME}“, ohne dir den Fokus zu nehmen. Gilt für neu geöffnete Tabs.
            </span>
          </span>
        </label>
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
