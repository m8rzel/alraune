// Anhang-Übertragungen abgeglichener und geteilter Projekte: Zeilen an der Nachricht (Fortschritt, Abbrechen, Wiederholen,
// Platzhalter „wird geholt“) und die Übersicht unter Einstellungen → Speicherort & Schlüssel. Live über das Ereignis 'sync.transfers'
// (der Hauptprozess drosselt auf höchstens vier Meldungen je Sekunde) – kein Dauer-Abfragen.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Ban, Check, CloudDownload, Clock, RotateCw, X } from 'lucide-react'
import type { SyncTransfer } from '@shared/api/sync'
import type { MessageAttachment } from '@shared/attachments'
import { bytesText, messageFileView, transferStatus, type MessageFileItem, type TransferTone } from '@shared/transfers'
import { act, invoke, onUiEvent } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { MessageAttachments } from '../Attachments'
import { IconButton } from '../ui'
import { t } from '@shared/i18n'

// ---------- Gemeinsamer Stand: eine Abfrage je Projekt, egal wie viele Nachrichten sie zeigen ----------

interface Feed {
  rows: SyncTransfer[]
  subs: Set<() => void>
  timer: ReturnType<typeof setTimeout> | null
  last: number
  stop: (() => void) | null
}
const OVERVIEW = '\u0000overview'
const feeds = new Map<string, Feed>()
const EMPTY: SyncTransfer[] = []

function load(key: string, f: Feed): void {
  f.last = Date.now()
  const opts = key === OVERVIEW ? { recent: true } : { projectId: key }
  invoke('sync.transfers', opts)
    .then((rows) => {
      f.rows = rows
      f.subs.forEach((fn) => fn())
    })
    .catch(() => {})
}

/** Neu laden, höchstens alle 300 ms (Fortschritt kommt in schneller Folge) */
function schedule(key: string, f: Feed): void {
  if (f.timer) return
  const wait = Math.max(0, 300 - (Date.now() - f.last))
  f.timer = setTimeout(() => {
    f.timer = null
    load(key, f)
  }, wait)
}

function subscribe(key: string, fn: () => void): () => void {
  let f = feeds.get(key)
  if (!f) {
    f = { rows: EMPTY, subs: new Set(), timer: null, last: 0, stop: null }
    feeds.set(key, f)
  }
  const feed = f
  feed.subs.add(fn)
  if (!feed.stop) {
    feed.stop = onUiEvent((e) => {
      if (e.type === 'sync.transfers' || e.type === 'sync.updated') schedule(key, feed)
      else if (key !== OVERVIEW && (e.type === 'message.created' || e.type === 'thread.updated') && e.projectId === key) schedule(key, feed)
    })
    load(key, feed)
  }
  return () => {
    feed.subs.delete(fn)
    if (feed.subs.size) return
    feed.stop?.()
    if (feed.timer) clearTimeout(feed.timer)
    feeds.delete(key)
  }
}

function useFeed(key: string): SyncTransfer[] {
  // stabil je Schlüssel: sonst meldet sich jede Darstellung ab und wieder an (und lädt neu)
  const sub = useCallback((fn: () => void) => subscribe(key, fn), [key])
  const get = useCallback(() => feeds.get(key)?.rows ?? EMPTY, [key])
  return useSyncExternalStore(sub, get)
}

const refresh = (): void => feeds.forEach((f, key) => schedule(key, f))

async function cancel(id: string): Promise<void> {
  await act('sync.cancelTransfer', id)
  refresh()
}
async function retry(id: string): Promise<void> {
  await act('sync.retryTransfer', id)
  refresh()
}

// ---------- Eine Zeile ----------

const TONE_TEXT: Record<TransferTone, string> = { muted: 'text-muted', active: 'text-accent', ok: 'text-ok', danger: 'text-danger' }

function StateIcon({ t }: { t: SyncTransfer | null }) {
  const size = 14
  if (!t) return <CloudDownload size={size} className="text-muted" />
  switch (t.state) {
    case 'running':
      return t.direction === 'up' ? <ArrowUp size={size} className="text-accent" /> : <ArrowDown size={size} className="text-accent" />
    case 'pending':
      return <Clock size={size} className="text-muted" />
    case 'done':
      return <Check size={size} className="text-ok" />
    case 'failed':
      return <AlertTriangle size={size} className="text-danger" />
    case 'cancelled':
    case 'skipped':
      return <Ban size={size} className="text-muted" />
  }
}

/** Zeile einer Übertragung; ohne Übertragung: Platzhalter für eine angekündigte, noch nicht geholte Datei */
export function TransferLine({ name, size, t: tr, project, className }: { name: string; size: number; t: SyncTransfer | null; project?: string; className?: string }) {
  const s = tr ? transferStatus(tr) : null
  const [busy, setBusy] = useState(false)
  const run = (fn: () => Promise<void>) => {
    setBusy(true)
    void fn().finally(() => setBusy(false))
  }
  return (
    <div
      className={cx('flex min-w-0 items-center gap-2.5 rounded-[12px] border border-line bg-surface px-3 py-2', className)}
      role="group"
      aria-label={t('Attachment {name}', { name })}
    >
      <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-hover">
        <StateIcon t={tr} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-[13.5px] font-medium" title={name}>
            {name}
          </span>
          <span className={cx('flex-none text-[12.5px] tabular-nums', s ? TONE_TEXT[s.tone] : 'text-muted')}>{s ? s.label : t('Fetching')}</span>
        </span>
        <span className={cx('min-w-0 text-[12px] text-muted', tr?.state === 'failed' ? 'line-clamp-2' : 'truncate')} title={s?.detail ?? undefined}>
          {project ? `${project} · ` : ''}
          {s ? (s.detail ?? bytesText(size)) : t('{size} · ready to fetch', { size: bytesText(size) })}
        </span>
        {(s?.percent != null || !tr) && (
          <span className="relative mt-0.5 h-[4px] w-full overflow-hidden rounded-full bg-line" aria-hidden>
            {s?.percent != null ? (
              <span className={cx('absolute inset-y-0 left-0 rounded-full transition-[width] duration-300', tr?.state === 'running' ? 'bg-accent' : 'bg-line3')} style={{ width: `${Math.max(2, s.percent)}%` }} />
            ) : (
              <span className="absolute inset-y-0 left-0 w-1/3 animate-pulse rounded-full bg-line3" />
            )}
          </span>
        )}
      </div>
      {tr && s?.canCancel && (
        <IconButton label={t('{name}: cancel transfer', { name })} disabled={busy} className="h-7 w-7 flex-none" onClick={() => run(() => cancel(tr.id))}>
          <X size={14} />
        </IconButton>
      )}
      {tr && s?.canRetry && (
        <IconButton label={t('{name}: try again', { name })} disabled={busy} className="h-7 w-7 flex-none" onClick={() => run(() => retry(tr.id))}>
          <RotateCw size={14} className={busy ? 'animate-spin' : undefined} />
        </IconButton>
      )}
    </div>
  )
}

// ---------- An der Nachricht ----------

const hasSyncedRefs = (meta: Record<string, unknown>): boolean => Array.isArray(meta.files) && meta.files.length > 0

/**
 * Anhänge einer gesendeten Nachricht samt Übertragungen. Nachrichten ohne Datei-Anhang und ohne abgeglichene Dateien
 * fragen nichts ab.
 */
export function MessageFiles({ list, meta, messageId, projectId, align = 'end' }: { list: MessageAttachment[]; meta: Record<string, unknown>; messageId: string; projectId: string; align?: 'start' | 'end' }) {
  if (!hasSyncedRefs(meta) && !list.some((a) => a.kind !== 'doc')) return <MessageAttachments list={list} align={align} />
  return <MessageFilesSynced list={list} meta={meta} messageId={messageId} projectId={projectId} align={align} />
}

function MessageFilesSynced({ list, meta, messageId, projectId, align }: { list: MessageAttachment[]; meta: Record<string, unknown>; messageId: string; projectId: string; align: 'start' | 'end' }) {
  const rows = useFeed(projectId)
  const now = useNow(rows.some((r) => r.state === 'done' && r.messageId === messageId))
  const view = messageFileView(meta, list, messageId, rows, now)
  return (
    <>
      <MessageAttachments list={view.attachments} align={align} />
      {view.items.length > 0 && (
        <div className={cx('flex w-full max-w-[400px] flex-col gap-1.5', align === 'end' ? 'self-end' : 'self-start')}>
          {view.items.map((it: MessageFileItem) => (
            <TransferLine key={it.id} name={it.name} size={it.size} t={it.transfer} />
          ))}
        </div>
      )}
    </>
  )
}

/** Uhrzeit, die nur solange weiterläuft, wie eine „fertig“-Zeile noch verschwinden muss */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [active])
  return active ? now : Date.now()
}

// ---------- Übersicht (Einstellungen → Speicherort & Schlüssel) ----------

export function TransfersOverview() {
  const rows = useFeed(OVERVIEW)
  const s = useStore()
  const nameOf = (id: string) => s.projects?.find((p) => p.id === id)?.name
  if (!rows.length) return <span className="text-[13px] text-muted">{t('Nothing is being transferred right now. When you attach a file in a synced project, it shows up here.')}</span>
  const running = rows.filter((r) => r.state === 'running' || r.state === 'pending').length
  const failed = rows.filter((r) => r.state === 'failed').length
  const summary = [running ? running === 1 ? t('1 running or waiting') : t('{count} running or waiting', { count: running }) : null, failed ? t('{count} failed', { count: failed }) : null].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-col gap-1.5">
      {summary && <span className="text-[13px] text-text2">{summary}</span>}
      {rows.map((row) => (
        <TransferLine key={row.id} name={row.name} size={row.size} t={row} project={nameOf(row.projectId)} />
      ))}
    </div>
  )
}
