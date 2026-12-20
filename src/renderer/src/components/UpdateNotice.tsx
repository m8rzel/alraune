// App-Updates in der Oberfläche: Hinweis unten links in der Sidebar und Zeile in Einstellungen → Allgemein.
// Prüfen, Laden und Einspielen macht der Hauptprozess (src/main/updater.ts).
import { Download, RefreshCw } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import type { UpdateState } from '@shared/ipc'
import { act, useApi } from '../lib/api'
import { toast } from '../lib/toast'
import { Button, Spinner } from './ui'

export function useUpdateState(): UpdateState | null {
  return useApi('update.state', [], (e) => e.type === 'update.changed').data ?? null
}

/** Sidebar unten links: nur sichtbar, solange ein Update lädt oder zum Neustart bereitliegt */
export function UpdateNotice() {
  const u = useUpdateState()
  if (!u || (u.status !== 'downloading' && u.status !== 'ready')) return null
  const ready = u.status === 'ready'
  return (
    <div className="flex-none px-3 pt-2" role="status" data-testid="update-notice">
      <div className="flex items-center gap-2 rounded-[10px] border border-line bg-surface px-2.5 py-2 text-xs leading-snug">
        <Download size={14} className="flex-none text-ink" />
        <span className="min-w-0 flex-1">
          <b className="font-medium text-ink">{PRODUCT_NAME} {u.version}</b>{' '}
          <span className="text-muted">{ready ? 'ist bereit' : `wird geladen … ${u.percent ?? 0} %`}</span>
        </span>
        {ready && (
          <Button size="sm" onClick={() => void act('update.install')}>
            Neu starten
          </Button>
        )}
      </div>
    </div>
  )
}

/** Ergebnis eines Klicks auf „Nach Updates suchen“ als Toast (Sidebar-Menü, dort ist die Einstellungszeile evtl. nicht sichtbar) */
export function toastUpdateResult(u: UpdateState): void {
  if (u.status === 'none') toast.success(`${PRODUCT_NAME} ${u.current} ist aktuell`)
  else if (u.status === 'downloading') toast.info(`Version ${u.version} wird geladen …`)
  else if (u.status === 'ready') toast.info(`Version ${u.version} ist geladen – Neustart spielt sie ein`)
  else if (u.status === 'error') toast.error(`Prüfen fehlgeschlagen: ${u.error ?? 'unbekannter Fehler'}`)
  else if (u.status === 'unsupported') toast.info('Updates gibt es nur in der installierten App')
  else toast.info('Suche nach Updates läuft')
}

const when = (iso?: string): string => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '')

/** Inhalt der Einstellungszeile „Software-Update“ */
export function UpdateSettings() {
  const u = useUpdateState()
  if (!u) return <span className="text-[14px] text-muted">…</span>
  if (u.status === 'unsupported') return <span className="text-[14px] text-muted">Version {u.current} · Updates nur in der installierten App</span>
  const busy = u.status === 'checking' || u.status === 'downloading'
  const line =
    u.status === 'checking'
      ? 'Suche nach Updates …'
      : u.status === 'downloading'
        ? `Version ${u.version} wird geladen … ${u.percent ?? 0} %`
        : u.status === 'ready'
          ? `Version ${u.version} ist geladen. Wird beim Neustart eingespielt.`
          : u.status === 'error'
            ? `Prüfen fehlgeschlagen: ${u.error ?? 'unbekannter Fehler'}`
            : u.status === 'none'
              ? `Aktuell · zuletzt geprüft ${when(u.checkedAt)}`
              : 'Wird nach dem Start und alle 30 Minuten geprüft.'
  return (
    <div className="flex flex-col gap-2 text-[14px]">
      <span>Version {u.current}</span>
      <span className={u.status === 'error' ? 'text-[#B45309]' : 'text-muted'}>{line}</span>
      <div className="flex gap-2">
        {u.status === 'ready' ? (
          <Button size="sm" onClick={() => void act('update.install')}>
            <RefreshCw size={13} /> Jetzt neu starten
          </Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => void act('update.check')}>
            {busy ? <Spinner /> : <RefreshCw size={13} />} Nach Updates suchen
          </Button>
        )}
      </div>
    </div>
  )
}
