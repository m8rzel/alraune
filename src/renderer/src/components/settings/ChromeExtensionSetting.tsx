// Einstellungen › Rechte › Browser für Tests › Chrome-Erweiterung: optionale Erweiterung zum Zuschauen in Chrome
// (Seitenleiste mit Verlauf je Thread, Stopp-Knopf, Tab-Gruppe). Verbindung über Native Messaging
// (src/main/browser/extension-bridge.ts); eingerichtet wird nur auf Klick.
import { useEffect, useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import { act, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { Button } from '../ui'

export function ChromeExtensionSetting({ chromeInstalled }: { chromeInstalled: boolean }) {
  const s = useApi('browser.extensionStatus', [])
  const [busy, setBusy] = useState(false)
  const { reload } = s
  // Verbindet sich die Erweiterung, soll das ohne Neuöffnen sichtbar werden
  useEffect(() => {
    const t = setInterval(reload, 3000)
    return () => clearInterval(t)
  }, [reload])
  const st = s.data
  const install = async () => {
    setBusy(true)
    const r = await act('browser.installExtensionHost')
    setBusy(false)
    if (r !== undefined) {
      toast.success('Verbindung eingerichtet. Chrome einmal neu starten, falls die Erweiterung schon geladen war.')
      reload()
    }
  }
  // Chrome öffnet chrome://-Adressen von außen nicht immer: Adresse zusätzlich in die Zwischenablage
  const openExtensions = async () => {
    const opened = await act('browser.openChromeExtensions')
    try {
      await navigator.clipboard.writeText('chrome://extensions')
      toast.info(
        opened
          ? 'Chrome geöffnet. Falls die Erweiterungs-Seite nicht erscheint: chrome://extensions ist kopiert, in die Adresszeile einfügen.'
          : 'chrome://extensions ist kopiert – in Chrome in die Adresszeile einfügen.'
      )
    } catch {
      toast.info('Bitte in Chrome öffnen: chrome://extensions')
    }
  }
  const status = !st ? '…' : st.connected ? `Verbunden${st.extensionVersion ? ` (Version ${st.extensionVersion})` : ''}` : st.hostInstalled ? 'Eingerichtet, Erweiterung nicht verbunden' : 'Nicht eingerichtet'
  const dot = st?.connected ? 'bg-run' : st?.hostInstalled ? 'bg-warn' : 'bg-faint'
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-[9px] border border-line3 bg-surface px-3 py-2.5 text-[12.5px] leading-snug" data-testid="chrome-extension-setting">
      <span className="flex items-center gap-2">
        <span className="text-[13.5px] font-medium">Chrome-Erweiterung</span>
        <span className="ml-auto inline-flex items-center gap-1.5 text-muted" data-testid="chrome-extension-status">
          <span className={`size-[7px] rounded-full ${dot}`} />
          {status}
        </span>
      </span>
      <span className="text-muted">
        Optional. Zeigt in Chrome eine Seitenleiste mit jedem Schritt der Agenten, Bildschirmfotos, einem Stopp-Knopf und einem Feld für Nachrichten an den Thread; Agenten-Tabs landen in der blauen
        Tab-Gruppe „{PRODUCT_NAME}“. Ohne Erweiterung funktioniert alles genauso. Cursor und Statusleiste zeichnet {PRODUCT_NAME} selbst.
      </span>
      <ol className="ml-4 list-decimal text-muted">
        <li>„Verbindung einrichten“ klicken (legt eine kleine Verbindungsdatei für Chrome an, nur für diese Erweiterung).</li>
        <li>In Chrome chrome://extensions öffnen und oben rechts den Entwicklermodus einschalten.</li>
        <li>„Entpackte Erweiterung laden“ und den Ordner wählen, den „Ordner im Finder zeigen“ öffnet.</li>
      </ol>
      {st?.extensionReload && (
        <span className="rounded-[7px] bg-warn/10 px-2.5 py-2 text-ink" role="status" data-testid="chrome-extension-reload">
          {st.extensionReload.reason === 'other-folder'
            ? `Chrome nutzt noch die Erweiterung aus dem alten Ordner (${st.extensionReload.from}).`
            : 'Chrome nutzt noch eine ältere Version der Erweiterung.'}{' '}
          In chrome://extensions die Alraune-Erweiterung entfernen und über „Entpackte Erweiterung laden“ den Ordner unten neu wählen.
        </span>
      )}
      {st?.extensionDir && (
        <span className="break-all font-mono text-[11.5px] text-faint" data-testid="chrome-extension-dir">
          {st.extensionDir}
        </span>
      )}
      <span className="text-faint">
        Geht genauso in Chrome Beta/Canary, Chromium, Edge, Brave, Vivaldi und Arc: dort die Erweiterung aus demselben Ordner laden. Die Verbindung hält sich nach Updates selbst aktuell; eine
        neue Version der Erweiterung übernimmt Chrome mit „Neu laden“ auf chrome://extensions.
      </span>
      <span className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void install()} disabled={busy}>
          {st?.hostInstalled ? 'Verbindung neu einrichten' : 'Verbindung einrichten'}
        </Button>
        <Button size="sm" onClick={() => void act('browser.revealExtension')} disabled={!st?.extensionDir}>
          Ordner im Finder zeigen
        </Button>
        <Button size="sm" onClick={() => void openExtensions()} disabled={!chromeInstalled}>
          chrome://extensions öffnen
        </Button>
      </span>
    </div>
  )
}
