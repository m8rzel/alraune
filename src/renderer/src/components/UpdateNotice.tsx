// App-Updates in der Oberfläche: Hinweis unten links in der Sidebar und Zeile in Einstellungen → Allgemein.
// Prüfen, Laden und Einspielen macht der Hauptprozess (src/main/updater.ts).
import { Download, RefreshCw } from 'lucide-react'
import { localeTag, t } from '@shared/i18n'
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
          <span className="text-muted">{ready ? t('is ready') : t('is downloading … {percent} %', { percent: u.percent ?? 0 })}</span>
        </span>
        {ready && (
          <Button size="sm" onClick={() => void act('update.install')}>
            {t('Restart')}
          </Button>
        )}
      </div>
    </div>
  )
}

/** Ergebnis eines Klicks auf „Nach Updates suchen“ als Toast (Sidebar-Menü, dort ist die Einstellungszeile evtl. nicht sichtbar) */
export function toastUpdateResult(u: UpdateState): void {
  if (u.status === 'none') toast.success(t('{product} {version} is up to date', { product: PRODUCT_NAME, version: u.current }))
  else if (u.status === 'downloading') toast.info(t('Version {version} is downloading …', { version: u.version }))
  else if (u.status === 'ready') toast.info(t('Version {version} is downloaded – a restart installs it', { version: u.version }))
  else if (u.status === 'error') toast.error(t('Check failed: {error}', { error: u.error ?? t('unknown error') }))
  else if (u.status === 'unsupported') toast.info(t('Updates are only available in the installed app'))
  else toast.info(t('Checking for updates'))
}

const when = (iso?: string): string => (iso ? new Date(iso).toLocaleString(localeTag(), { dateStyle: 'short', timeStyle: 'short' }) : '')

/** Inhalt der Einstellungszeile „Software-Update“ */
export function UpdateSettings() {
  const u = useUpdateState()
  if (!u) return <span className="text-[14px] text-muted">…</span>
  if (u.status === 'unsupported') return <span className="text-[14px] text-muted">{t('Version {version} · updates only in the installed app', { version: u.current })}</span>
  const busy = u.status === 'checking' || u.status === 'downloading'
  const line =
    u.status === 'checking'
      ? t('Checking for updates …')
      : u.status === 'downloading'
        ? t('Version {version} is downloading … {percent} %', { version: u.version, percent: u.percent ?? 0 })
        : u.status === 'ready'
          ? t('Version {version} is downloaded. It will be installed on restart.', { version: u.version })
          : u.status === 'error'
            ? t('Check failed: {error}', { error: u.error ?? t('unknown error') })
            : u.status === 'none'
              ? t('Up to date · last checked {when}', { when: when(u.checkedAt) })
              : t('Checked after launch and every 30 minutes.')
  return (
    <div className="flex flex-col gap-2 text-[14px]">
      <span>{t('Version {version}', { version: u.current })}</span>
      <span className={u.status === 'error' ? 'text-[#B45309]' : 'text-muted'}>{line}</span>
      <div className="flex gap-2">
        {u.status === 'ready' ? (
          <Button size="sm" onClick={() => void act('update.install')}>
            <RefreshCw size={13} /> {t('Restart now')}
          </Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => void act('update.check')}>
            {busy ? <Spinner /> : <RefreshCw size={13} />} {t('Check for updates')}
          </Button>
        )}
      </div>
    </div>
  )
}
