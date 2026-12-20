// Live-Artefakte in der Oberfläche: Brücke zwischen dem Laufzeit-Skript im iframe und dem Vermittler im Hauptprozess,
// Zustimmungsdialog, Hinweis bei fehlendem Connector und die Anzeige „Live“ mit Protokoll und Widerruf.
// Nachrichten zählen nur aus dem eigenen iframe (event.source); Artefakt und Version setzt diese Komponente selbst.
// Der Kanal (MessageChannel) kommt bei jedem Seitenaufruf neu; ältere Kanäle werden geschlossen.
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Radio } from 'lucide-react'
import type { RuntimeInfo, RuntimeLogEntry, RuntimeReply } from '@shared/api/runtime'
import { friendlyError, invoke, onUiEvent } from '../../lib/api'
import { agoShort } from '../../lib/format'
import { useStore } from '../../lib/store'
import { Button, Modal, Spinner } from '../ui'
import { Checkbox, confirmDialog } from '../controls'

const STATUS_LABELS: Record<string, string> = {
  ok: 'gelesen',
  cache: 'gespeicherter Stand',
  consent_denied: 'nicht erlaubt',
  server_not_connected: 'Connector fehlt',
  blocked: 'im Projekt gesperrt',
  write_not_allowed: 'Ändern nicht erlaubt',
  not_declared: 'nicht erklärt',
  rate_limited: 'zu viele Aufrufe',
  too_large: 'Antwort zu groß',
  timeout: 'keine Antwort',
  tool_error: 'Fehler im Werkzeug',
  unavailable: 'nicht erreichbar',
  cancelled: 'abgebrochen'
}

/** Fähigkeiten, die die Seite nach dem Manifest nutzen darf */
function capsOf(i: RuntimeInfo | null): string[] {
  if (!i) return []
  return [...(i.servers.length ? ['mcp'] : []), ...(i.store ? ['store'] : []), ...(i.downloads ? ['downloads'] : [])]
}

const toolKey = (server: string, tool: string) => `${server}/${tool}`

/** Brücke für ein iframe mit Artefakt-Seite. Liefert die Fähigkeiten und die nötigen Overlays (Dialog, Hinweis, Anzeige). */
export function useArtifactRuntime(frame: RefObject<HTMLIFrameElement | null>, artifact: { id: string; version: number; title: string }) {
  const [info, setInfo] = useState<RuntimeInfo | null>(null)
  const [asking, setAsking] = useState<RuntimeInfo | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  const decide = useRef<((ok: boolean) => void) | null>(null)
  const waiting = useRef<Promise<boolean> | null>(null)
  const ports = useRef<MessagePort[]>([])
  const key = useRef(artifact)
  key.current = artifact

  const loadInfo = useCallback(async (): Promise<RuntimeInfo | null> => {
    const { id, version } = key.current
    const i = await invoke('hub.runtime.info', id, version).catch(() => null)
    if (key.current.id === id && key.current.version === version) setInfo(i)
    return i
  }, [])

  useEffect(() => {
    setInfo(null)
    setMissing(null)
    void loadInfo()
  }, [artifact.id, artifact.version, loadInfo])

  /** Zustimmung erfragen; gleichzeitige Aufrufe teilen sich einen Dialog. */
  const askConsent = useCallback((): Promise<boolean> => {
    if (waiting.current) return waiting.current
    waiting.current = (async () => {
      const i = await loadInfo()
      if (!i) return false
      if (i.consent) return i.consent.allow
      const ok = await new Promise<boolean>((resolve) => {
        decide.current = resolve
        setAsking(i)
      })
      return ok
    })().finally(() => {
      waiting.current = null
    })
    return waiting.current
  }, [loadInfo])

  const call = useCallback(
    async (body: unknown): Promise<RuntimeReply> => {
      const { id, version } = key.current
      const run = () =>
        invoke('hub.runtime.call', id, version, body as never).catch(
          (e): RuntimeReply => ({ ok: false, code: 'unavailable', message: friendlyError(e) })
        )
      let r = await run()
      if (!r.ok && r.code === 'consent_required') {
        r = (await askConsent()) ? await run() : { ok: false, code: 'consent_denied', message: 'Der Zugriff wurde abgelehnt' }
        // Abgelehnt oder Teil abgewählt: der zweite Versuch kann erneut „fehlt“ melden – nicht noch einmal fragen
        if (!r.ok && r.code === 'consent_required') r = { ok: false, code: 'consent_denied', message: 'Der Zugriff wurde abgelehnt' }
      }
      if (!r.ok && r.code === 'server_not_connected') setMissing(r.server ?? null)
      return r
    },
    [askConsent]
  )

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const d = e.data as Record<string, unknown> | null
      if (!d || typeof d !== 'object' || d.__ls !== 1 || d.type !== 'runtime' || 'cmd' in d) return
      const port = e.ports?.[0]
      if (!port) return
      // Neuer Seitenaufruf: alte Kanäle gelten nicht mehr
      for (const p of ports.current) p.close()
      ports.current = [port]
      void loadInfo().then((i) => {
        const caps = capsOf(i)
        port.postMessage({ type: 'hello', capabilities: caps, ...(i?.store ? { userId: i.userId } : {}) })
        if (!caps.length) return port.close()
        port.onmessage = (ev) => {
          const m = ev.data as { type?: unknown; id?: unknown; body?: unknown } | null
          if (!m || m.type !== 'request' || typeof m.id !== 'number') return
          const reqId = m.id
          void call(m.body).then((reply) => {
            if (ports.current.includes(port)) port.postMessage({ type: 'reply', id: reqId, reply })
          })
        }
      })
    }
    window.addEventListener('message', onMsg)
    return () => {
      window.removeEventListener('message', onMsg)
      for (const p of ports.current) p.close()
      ports.current = []
    }
  }, [frame, call, loadInfo])

  // Speicher geändert (diese oder eine andere Seite, ein anderes Fenster, der Abgleich): Seite liest neu (onSnapshot)
  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type !== 'artifact.store' || e.artifactId !== key.current.id) return
        for (const p of ports.current) p.postMessage({ type: 'event', topic: 'store' })
      }),
    []
  )

  const overlay = (
    <>
      {asking && (
        <ConsentDialog
          info={asking}
          title={artifact.title}
          onDecide={async (allow, tools) => {
            await invoke('hub.runtime.consent', asking.artifactId, asking.version, { allow, tools }).catch(() => null)
            setAsking(null)
            await loadInfo()
            decide.current?.(allow && tools.length > 0)
            decide.current = null
          }}
        />
      )}
      {missing && <MissingConnector server={missing} onClose={() => setMissing(null)} />}
    </>
  )
  const badge: ReactNode = capsOf(info).length && info ? <LiveBadge info={info} title={artifact.title} onChanged={() => void loadInfo()} /> : null
  return { info, overlay, badge }
}

function ConsentDialog({ info, title, onDecide }: { info: RuntimeInfo; title: string; onDecide: (allow: boolean, tools: string[]) => Promise<void> }) {
  const all = info.servers.flatMap((s) => s.tools.map((t) => toolKey(s.server, t)))
  const [picked, setPicked] = useState<Set<string>>(() => new Set(all))
  const [busy, setBusy] = useState(false)
  const done = async (allow: boolean) => {
    setBusy(true)
    await onDecide(allow, allow ? [...picked] : [])
  }
  return (
    <Modal
      title="Live-Daten erlauben?"
      onClose={() => !busy && void done(false)}
      width={500}
      footer={
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={() => void done(false)}>
            Ablehnen
          </Button>
          <Button variant="primary" disabled={busy || picked.size === 0} onClick={() => void done(true)} data-autofocus>
            Erlauben
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-[13px]">
        <p className="text-muted">
          „{title}“ möchte über deine Connectors Daten lesen. Die Seite bekommt nur die Antworten, nie deine Zugangsdaten, und kann nichts ändern.
        </p>
        {info.askAgain === 'author' && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">
            Die Seite wurde {info.author ? `von ${info.author}` : 'von jemand anderem'} geändert, seit du zugestimmt hast. Bitte prüfe sie, bevor du sie wieder lesen lässt.
          </p>
        )}
        {info.askAgain === 'connector' && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">Seit deiner Zustimmung wird ein anderer Connector verwendet. Bitte bestätige ihn.</p>
        )}
        {info.author && <p className="text-[12px] text-muted">Zuletzt geändert von {info.fromTeam ? info.author : `${info.author} auf diesem Gerät`}.</p>}
        {info.servers.map((s) => (
          <div key={s.server} className="rounded-lg border border-line2 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-medium text-ink">{s.connector ?? s.server}</span>
              <span className="text-[12px] text-muted">{s.connector ? 'verbunden' : 'in diesem Projekt nicht verbunden'}</span>
            </div>
            <div className="flex flex-col gap-1.5">
              {s.tools.map((t) => {
                const k = toolKey(s.server, t)
                return (
                  <label key={k} className="flex items-center gap-2">
                    <Checkbox
                      checked={picked.has(k)}
                      label={`${t} erlauben`}
                      onChange={(v) =>
                        setPicked((p) => {
                          const n = new Set(p)
                          if (v) n.add(k)
                          else n.delete(k)
                          return n
                        })
                      }
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-ink">{s.descriptions[t] ?? t}</span>
                      {s.descriptions[t] && <span className="truncate text-[11.5px] text-muted">{t} · lesen</span>}
                    </span>
                  </label>
                )
              })}
              {s.write.map((t) => (
                <div key={t} className="flex items-center gap-2 pl-6 text-muted">
                  <span>{t}</span>
                  <span className="text-[12px]">ändern – für Seiten noch nicht möglich</span>
                </div>
              ))}
            </div>
          </div>
        ))}
        <p className="text-[12px] text-muted">Du kannst die Zustimmung jederzeit über „Live“ oben an der Seite zurücknehmen.</p>
      </div>
    </Modal>
  )
}

function MissingConnector({ server, onClose }: { server: string; onClose: () => void }) {
  const s = useStore()
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center">
      <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-line2 bg-pop px-4 py-2.5 text-[13px] shadow-[0_4px_16px_rgba(0,0,0,0.14)]">
        <span className="text-ink">Diese Seite braucht den Connector „{server}“, der in diesem Projekt nicht verbunden ist.</span>
        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            onClose()
            s.openSettings('connectors')
          }}
        >
          Connector verbinden
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Später
        </Button>
      </div>
    </div>
  )
}

function LiveBadge({ info, title, onChanged }: { info: RuntimeInfo; title: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [log, setLog] = useState<RuntimeLogEntry[] | null>(null)
  useEffect(() => {
    if (!open) return
    setLog(null)
    void invoke('hub.runtime.log', info.artifactId)
      .then(setLog)
      .catch(() => setLog([]))
  }, [open, info.artifactId])
  const c = info.consent
  const state = !c ? 'Noch nicht gefragt' : c.allow ? `Erlaubt ${agoShort(c.at)}` : `Abgelehnt ${agoShort(c.at)}`
  return (
    <>
      <button
        type="button"
        aria-label="Live-Daten"
        data-tip={info.servers.length ? 'Diese Seite liest Daten aus deinen Connectors' : info.store ? 'Diese Seite speichert eigene Daten' : 'Diese Seite kann Dateien speichern'}
        onClick={() => setOpen(true)}
        className="flex h-8 items-center gap-1.5 rounded-lg border border-line2 bg-pop px-2.5 text-[12.5px] text-ink shadow-[0_2px_8px_rgba(0,0,0,0.12)] hover:bg-hover"
      >
        <Radio size={14} /> Live
      </button>
      {open && (
        <Modal title={`Live-Daten · ${title}`} onClose={() => setOpen(false)} width={520}>
          <div className="flex flex-col gap-4 text-[13px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">{info.servers.length ? state : 'Keine Connectors'}</span>
              {c && info.servers.length > 0 && (
                <Button
                  size="sm"
                  onClick={async () => {
                    if (!(await confirmDialog('Die Seite fragt beim nächsten Aufruf wieder nach. Gespeicherte Antworten werden gelöscht.', { title: 'Zustimmung zurücknehmen', confirmLabel: 'Zurücknehmen' }))) return
                    await invoke('hub.runtime.revoke', info.artifactId).catch(() => undefined)
                    onChanged()
                    setOpen(false)
                  }}
                >
                  Zustimmung zurücknehmen
                </Button>
              )}
            </div>
            {info.servers.map((s) => (
              <div key={s.server}>
                <div className="font-medium text-ink">
                  {s.connector ?? s.server} <span className="font-normal text-muted">{s.connector ? '' : '· nicht verbunden'}</span>
                </div>
                <div className="text-muted">
                  Lesen: {s.tools.map((t) => (c?.tools.includes(toolKey(s.server, t)) || !c ? t : `${t} (abgewählt)`)).join(', ')}
                  {s.write.length ? ` · Ändern (gesperrt): ${s.write.join(', ')}` : ''}
                </div>
              </div>
            ))}
            {info.store && (
              <div>
                <div className="font-medium text-ink">Speicher der Seite</div>
                <div className="text-muted">
                  Die Seite legt eigene Einträge an; sie bleiben bei dieser Seite und gleichen sich über deine Geräte ab
                  {Object.keys(info.store.rules).length ? ` · eigene Regeln für ${Object.keys(info.store.rules).length === 1 ? 'eine Sammlung' : `${Object.keys(info.store.rules).length} Sammlungen`}` : ''}.
                </div>
              </div>
            )}
            {info.downloads && (
              <div>
                <div className="font-medium text-ink">Dateien speichern</div>
                <div className="text-muted">Nur über den Speichern-Dialog – du wählst jedes Mal den Ort.</div>
              </div>
            )}
            <div>
              <div className="mb-1 font-medium text-ink">Letzte Aufrufe</div>
              {!log ? (
                <Spinner />
              ) : !log.length ? (
                <div className="text-muted">Noch keine.</div>
              ) : (
                <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
                  {log.slice(0, 30).map((e, i) => (
                    <li key={i} className="flex justify-between gap-3">
                      <span className="truncate text-ink">
                        {e.server === 'downloads' ? 'Datei' : e.server} · {e.tool}
                      </span>
                      <span className="flex-none text-muted">
                        {STATUS_LABELS[e.status] ?? e.status} · {agoShort(e.at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
