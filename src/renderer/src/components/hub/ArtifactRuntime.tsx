// Live-Artefakte in der Oberfläche: Brücke zwischen dem Laufzeit-Skript im iframe und dem Vermittler im Hauptprozess,
// Zustimmungsdialog, Hinweis bei fehlendem Connector und die Anzeige „Live“ mit Protokoll und Widerruf.
// Nachrichten zählen nur aus dem eigenen iframe (event.source); Artefakt und Version setzt diese Komponente selbst.
// Der Kanal (MessageChannel) kommt bei jedem Seitenaufruf neu; ältere Kanäle werden geschlossen.
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Radio } from 'lucide-react'
import type { RuntimeInfo, RuntimeLogEntry, RuntimeReply } from '@shared/api/runtime'
import type { RenderedPage } from '@shared/api/share'
import { friendlyError, invoke, onUiEvent } from '../../lib/api'
import { agoShort } from '../../lib/format'
import { useStore } from '../../lib/store'
import { Button, Modal, Spinner } from '../ui'
import { Checkbox, confirmDialog } from '../controls'

const STATUS_LABELS: Record<string, string> = {
  ok: 'gelesen',
  write: 'geändert',
  confirm_required: 'nicht bestätigt',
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
  cancelled: 'abgebrochen',
  not_granted: 'nicht verfügbar',
  invalid_request: 'ungültige Anfrage',
  secret_missing: 'Geheimnis fehlt'
}

/** Fähigkeiten, die die Seite nach dem Manifest nutzen darf */
function capsOf(i: RuntimeInfo | null): string[] {
  if (!i) return []
  return [
    ...(i.servers.length ? ['mcp'] : []),
    ...(i.store ? ['store'] : []),
    ...(i.downloads ? ['downloads'] : []),
    ...(i.room ? ['room'] : []),
    // ohne passende Harness (oder von der Organisation gesperrt) gibt es ask nicht: use('ask') → null
    ...(i.ask?.harness ? ['ask'] : []),
    ...(i.fetch?.length ? ['fetch'] : [])
  ]
}

/** Anfragen, die eine Seiten-Instanz brauchen (Raum, Antworten): die Oberfläche setzt sie, nie die Seite */
const INSTANCE_OPS = new Set(['room.join', 'room.leave', 'room.emit', 'room.presence', 'ask', 'ask.cancel'])

const toolKey = (server: string, tool: string) => `${server}/${tool}`

// ---------- Erfasster Stand für Lese-Links ----------

/** Offene Vorschau-Rahmen je Artefakt (nur Live-Seiten antworten auf die Anfrage, page-snapshot.ts im Hauptprozess) */
const openFrames = new Map<string, Set<RefObject<HTMLIFrameElement | null>>>()

/**
 * Fertig gerenderten Stand einer geöffneten Live-Seite holen: Anfrage an den Rahmen (postMessage, die Seite bleibt
 * ohne same-origin), Antwort nur vom selben Rahmen mit passender Kennung. null: keine Vorschau offen oder keine Antwort.
 */
export function captureRendered(artifactId: string, timeoutMs = 3000): Promise<RenderedPage | null> {
  const frames = [...(openFrames.get(artifactId) ?? [])].map((r) => r.current?.contentWindow).filter((w): w is Window => !!w)
  if (!frames.length) return Promise.resolve(null)
  const nonce = crypto.randomUUID()
  return new Promise((resolve) => {
    const done = (v: RenderedPage | null) => {
      window.removeEventListener('message', onMsg)
      clearTimeout(timer)
      resolve(v)
    }
    const onMsg = (e: MessageEvent) => {
      if (!frames.includes(e.source as Window)) return
      const d = e.data as { __ls?: unknown; type?: unknown; nonce?: unknown; html?: unknown } | null
      if (!d || d.__ls !== 1 || d.type !== 'snapshot' || d.nonce !== nonce) return
      done(typeof d.html === 'string' && d.html.trim() ? { html: d.html, at: new Date().toISOString() } : null)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    window.addEventListener('message', onMsg)
    for (const w of frames) w.postMessage({ __ls: 1, type: 'snapshot-request', nonce }, '*')
  })
}

/** „Link folgt der neuesten Version“ bei Live-Seiten: so oft fragt die offene Vorschau, ob eine Aktualisierung fällig ist */
const FOLLOW_CHECK_MS = 60_000

/** Brücke für ein iframe mit Artefakt-Seite. Liefert die Fähigkeiten und die nötigen Overlays (Dialog, Hinweis, Anzeige). */
export function useArtifactRuntime(frame: RefObject<HTMLIFrameElement | null>, artifact: { id: string; version: number; title: string }) {
  const [info, setInfo] = useState<RuntimeInfo | null>(null)
  const infoRef = useRef<RuntimeInfo | null>(null)
  infoRef.current = info
  const [asking, setAsking] = useState<RuntimeInfo | null>(null)
  const [missing, setMissing] = useState<{ server: string; match?: string; inactive: boolean } | null>(null)
  const [confirming, setConfirming] = useState<{ server: string; tool: string; input: Record<string, unknown>; done: (r: 'once' | 'always' | null) => void } | null>(null)
  const confirmQueue = useRef<Promise<unknown>>(Promise.resolve())
  const decide = useRef<((ok: boolean) => void) | null>(null)
  const waiting = useRef<Promise<boolean> | null>(null)
  const ports = useRef<MessagePort[]>([])
  /** Seiten-Instanz des aktuellen Kanals (je Seitenaufruf neu) */
  const instance = useRef<string | null>(null)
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

  // Rahmen für captureRendered anmelden, solange diese Vorschau offen ist
  useEffect(() => {
    const set = openFrames.get(artifact.id) ?? new Set()
    set.add(frame)
    openFrames.set(artifact.id, set)
    return () => {
      set.delete(frame)
      if (!set.size) openFrames.delete(artifact.id)
    }
  }, [artifact.id, frame])

  // Live-Seite mit folgendem Lese-Link: fällig (höchstens alle 15 Minuten)? Dann Stand erfassen; der Hauptprozess lädt
  // nur hoch, wenn er sich geändert hat
  const live = !!info
  useEffect(() => {
    if (!live) return
    const id = artifact.id
    let stop = false
    const tick = async () => {
      const due = await invoke('share.linkFollowDue', id).catch(() => false)
      if (!due || stop) return
      const r = await captureRendered(id)
      if (r && !stop) await invoke('share.linkFollowRendered', id, r).catch(() => 0)
    }
    const first = setTimeout(() => void tick(), 8000)
    const t = setInterval(() => void tick(), FOLLOW_CHECK_MS)
    return () => {
      stop = true
      clearTimeout(first)
      clearInterval(t)
    }
  }, [artifact.id, live])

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
      // Schreibender Aufruf: jedes Mal mit Vorschau fragen (nacheinander, nie zwei Dialoge zugleich)
      if (!r.ok && r.code === 'confirm_required') {
        const b = (body ?? {}) as { server?: unknown; tool?: unknown; input?: unknown }
        // fetch: was zu bestätigen ist, sagt der Vermittler (Methode, Host, Adresse, Körper)
        const req = r.confirm ?? { server: String(b.server ?? ''), tool: String(b.tool ?? ''), input: (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown> }
        const ask = confirmQueue.current.then(() => new Promise<'once' | 'always' | null>((resolve) => setConfirming({ ...req, done: resolve })))
        confirmQueue.current = ask.catch(() => null)
        const answer = await ask
        setConfirming(null)
        if (!answer) return { ok: false, code: 'consent_denied', message: 'Die Änderung wurde nicht bestätigt' }
        await invoke('hub.runtime.confirmWrite', id, version, { ...req, always: answer === 'always' }).catch(() => undefined)
        if (answer === 'always') void loadInfo()
        r = await run()
      }
      if (!r.ok && r.code === 'server_not_connected' && r.server)
        setMissing({ server: r.server, match: infoRef.current?.servers.find((m) => m.server === r.server)?.match, inactive: r.inactive === true })
      return r
    },
    [askConsent, loadInfo]
  )

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const d = e.data as Record<string, unknown> | null
      if (!d || typeof d !== 'object' || d.__ls !== 1 || d.type !== 'runtime' || 'cmd' in d) return
      const port = e.ports?.[0]
      if (!port) return
      // Neuer Seitenaufruf: alte Kanäle gelten nicht mehr (Räume verlassen, laufende Antworten abbrechen)
      for (const p of ports.current) p.close()
      if (instance.current) void invoke('hub.runtime.closeInstance', instance.current).catch(() => undefined)
      ports.current = [port]
      const inst = crypto.randomUUID()
      instance.current = inst
      void loadInfo().then((i) => {
        const caps = capsOf(i)
        port.postMessage({ type: 'hello', capabilities: caps, ...(i?.store || i?.room ? { userId: i.userId } : {}) })
        if (!caps.length) return port.close()
        port.onmessage = (ev) => {
          const m = ev.data as { type?: unknown; id?: unknown; body?: unknown } | null
          if (!m || m.type !== 'request' || typeof m.id !== 'number') return
          const reqId = m.id
          const body = m.body && typeof m.body === 'object' && INSTANCE_OPS.has(String((m.body as { op?: unknown }).op)) ? { ...(m.body as object), instance: inst } : m.body
          void call(body).then((reply) => {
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
      if (instance.current) void invoke('hub.runtime.closeInstance', instance.current).catch(() => undefined)
      instance.current = null
    }
  }, [frame, call, loadInfo])

  // Speicher geändert (diese oder eine andere Seite, ein anderes Fenster, der Abgleich): Seite liest neu (onSnapshot)
  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type === 'artifact.push') {
          if (e.instance === instance.current) for (const p of ports.current) p.postMessage({ type: 'push', push: e.push })
          return
        }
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
          onDecide={async (allow, tools, ask, hosts, autoWrite) => {
            await invoke('hub.runtime.consent', asking.artifactId, asking.version, { allow, tools, ask, hosts, autoWrite }).catch(() => null)
            setAsking(null)
            await loadInfo()
            decide.current?.(allow && (tools.length > 0 || ask || hosts.length > 0))
            decide.current = null
          }}
        />
      )}
      {missing && <MissingConnector {...missing} onClose={() => setMissing(null)} />}
      {confirming && (
        <WriteConfirm
          title={artifact.title}
          connector={confirming.server === 'fetch' ? `„${confirming.tool.split(' ')[1] ?? ''}“` : (info?.servers.find((s) => s.server === confirming.server)?.connector ?? confirming.server)}
          description={
            confirming.server === 'fetch'
              ? `Daten ${methodLabel(confirming.tool.split(' ')[0] ?? '')}`
              : (info?.servers.find((s) => s.server === confirming.server)?.descriptions[confirming.tool] ?? null)
          }
          tool={confirming.tool}
          input={confirming.input}
          offerAuto={info?.autoWrite === true}
          onDecide={(a) => confirming.done(a)}
        />
      )}
    </>
  )
  const badge: ReactNode = capsOf(info).length && info ? <LiveBadge info={info} title={artifact.title} onChanged={() => void loadInfo()} /> : null
  return { info, overlay, badge }
}

function ConsentDialog({
  info,
  title,
  onDecide
}: {
  info: RuntimeInfo
  title: string
  onDecide: (allow: boolean, tools: string[], ask: boolean, hosts: string[], autoWrite: boolean) => Promise<void>
}) {
  // Lesende Werkzeuge vorausgewählt, schreibende nur ausdrücklich
  const all = info.servers.flatMap((s) => s.tools.map((t) => toolKey(s.server, t)))
  const [picked, setPicked] = useState<Set<string>>(() => new Set(all))
  const toggle = (k: string, v: boolean) =>
    setPicked((p) => {
      const n = new Set(p)
      if (v) n.add(k)
      else n.delete(k)
      return n
    })
  const readFrom = new Set(info.servers.filter((s) => s.tools.length).map((s) => s.connector ?? s.server))
  const writeTo = new Set(info.servers.filter((s) => s.write.length).map((s) => s.connector ?? s.server))
  const crossing = [...writeTo].some((w) => [...readFrom].some((r) => r !== w))
  const [busy, setBusy] = useState(false)
  const canAsk = !!info.ask?.harness
  // Antworten kosten Kontingent: nur auf ausdrückliches Häkchen
  const [ask, setAsk] = useState(false)
  // Adressen je Host, einzeln abwählbar (vorausgewählt wie lesende Werkzeuge)
  const [hosts, setHosts] = useState<Set<string>>(() => new Set((info.fetch ?? []).map((h) => h.host)))
  const toggleHost = (h: string, v: boolean) =>
    setHosts((p) => {
      const n = new Set(p)
      if (v) n.add(h)
      else n.delete(h)
      return n
    })
  // Ändert die Seite etwas (Werkzeuge unter write, Methoden außer GET/HEAD)? Dann – wenn Einstellung und Richtlinie es
  // zulassen – das Häkchen „ohne Nachfrage“ anbieten; nur ausdrücklich (Adressen mit Senden sind vorausgewählt)
  const changes = info.servers.some((s) => s.write.length > 0) || (info.fetch ?? []).some((h) => h.methods.some((m) => m !== 'GET' && m !== 'HEAD'))
  const offerAuto = changes && info.autoWrite
  const [autoWrite, setAutoWrite] = useState(false)
  const silent = offerAuto && autoWrite
  const done = async (allow: boolean) => {
    setBusy(true)
    await onDecide(allow, allow ? [...picked] : [], allow && canAsk && ask, allow ? [...hosts] : [], allow && silent)
  }
  const nothing = picked.size === 0 && !(canAsk && ask) && hosts.size === 0
  const harnessName = info.ask?.harness === 'claude-code' ? 'Claude Code' : (info.ask?.harness ?? '')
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
          <Button variant="primary" disabled={busy || nothing} onClick={() => void done(true)} data-autofocus>
            Erlauben
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-[13px]">
        {info.servers.length > 0 && (
          <p className="text-muted">
            „{title}“ möchte über deine Connectors Daten lesen{writeTo.size ? ' und ändern' : ''}. Die Seite bekommt nur die Antworten, nie deine Zugangsdaten.
            {writeTo.size ? (silent ? ' Änderungen laufen ohne Rückfrage und stehen im Protokoll.' : ' Jede Änderung zeigt dir vorher, was geschickt wird.') : ' Sie kann nichts ändern.'}
          </p>
        )}
        {canAsk && (
          <label className="flex items-start gap-2 rounded-lg border border-line2 p-3">
            <Checkbox checked={ask} label="Antworten erzeugen erlauben" onChange={setAsk} />
            <span className="flex min-w-0 flex-col">
              <span className="text-ink">Kurze Antworten mit {harnessName} erzeugen</span>
              <span className="text-[12px] text-muted">
                Die Seite schickt Text an {harnessName} auf diesem Mac und bekommt die Antwort – ohne Werkzeuge, ohne Zugriff auf deine Dateien, ohne Gedächtnis. Es läuft über dein eigenes Konto und zählt zu deinem
                Kontingent (höchstens 6 pro Minute, 60 am Tag).
              </span>
            </span>
          </label>
        )}
        {crossing && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">
            Achtung: Die Seite liest aus {[...readFrom].join(', ')} und schreibt in {[...writeTo].join(', ')}. So können Daten von einem Dienst in einen anderen gelangen.
          </p>
        )}
        {info.askAgain === 'author' && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">
            Die Seite wurde {info.author ? `von ${info.author}` : 'von jemand anderem'} geändert, seit du zugestimmt hast. Bitte prüfe sie, bevor du sie wieder lesen lässt.
          </p>
        )}
        {info.askAgain === 'account' && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">Auf diesem Gerät hat bisher jemand anderes zugestimmt. Jede Person entscheidet selbst.</p>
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
                    <Checkbox checked={picked.has(k)} label={`${t} erlauben`} onChange={(v) => toggle(k, v)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-ink">{s.descriptions[t] ?? t}</span>
                      {s.descriptions[t] && <span className="truncate text-[11.5px] text-muted">{t} · lesen</span>}
                    </span>
                  </label>
                )
              })}
              {s.write.map((t) => {
                const k = toolKey(s.server, t)
                return (
                  <label key={k} className="flex items-center gap-2">
                    <Checkbox checked={picked.has(k)} label={`${t} erlauben`} onChange={(v) => toggle(k, v)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-ink">{s.descriptions[t] ?? t}</span>
                      <span className="truncate text-[11.5px] text-muted">{t} · ändert Daten{silent ? ', ohne Rückfrage' : ', fragt bei jedem Aufruf'}</span>
                    </span>
                  </label>
                )
              })}
            </div>
          </div>
        ))}
        {(info.fetch ?? []).length > 0 && (
          <div className="rounded-lg border border-line2 p-3">
            <div className="mb-2 font-medium text-ink">Internet-Adressen</div>
            <p className="mb-2 text-[12px] text-muted">
              Die Seite ruft diese Adressen über die App ab. Geheimnisse aus deinem Tresor werden erst dort eingesetzt und in den Antworten geschwärzt – die Seite sieht sie nie.
            </p>
            <div className="flex flex-col gap-1.5">
              {(info.fetch ?? []).map((h) => {
                const writes = h.methods.filter((m) => m !== 'GET' && m !== 'HEAD')
                return (
                  <label key={h.host} className="flex items-start gap-2">
                    <Checkbox checked={hosts.has(h.host)} label={`${h.host} erlauben`} onChange={(v) => toggleHost(h.host, v)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-ink">{h.host}</span>
                      <span className="truncate text-[11.5px] text-muted">
                        {h.paths.join(', ')} · {writes.length ? `lesen, außerdem ${writes.map(methodLabel).join(', ')} (${silent ? 'ohne Rückfrage' : 'fragt bei jedem Aufruf'})` : 'nur lesen'}
                      </span>
                      {h.secrets.length > 0 && (
                        <span className="text-[11.5px] text-muted">
                          Nutzt {h.secrets.join(', ')}
                          {h.missing.length ? ` – fehlt noch: ${h.missing.join(', ')} (Einstellungen › Live-Seiten)` : ''}
                        </span>
                      )}
                    </span>
                  </label>
                )
              })}
            </div>
          </div>
        )}
        {offerAuto && (
          <label className="flex items-start gap-2 rounded-lg border border-line2 p-3">
            <Checkbox checked={autoWrite} label="Änderungen dieser Seite ohne Nachfrage erlauben" onChange={setAutoWrite} />
            <span className="flex min-w-0 flex-col">
              <span className="text-ink">Änderungen dieser Seite ohne Nachfrage erlauben</span>
              <span className="text-[12px] text-muted">Die oben erlaubten Änderungen laufen ohne Bestätigung je Aufruf. Jeder Aufruf steht im Protokoll unter „Live“.</span>
            </span>
          </label>
        )}
        <p className="text-[12px] text-muted">Du kannst die Zustimmung jederzeit über „Live“ oben an der Seite zurücknehmen.</p>
      </div>
    </Modal>
  )
}

// Verbunden wird immer mit dem eigenen Konto: jede Person im Team braucht den Connector selbst (Zugangsdaten bleiben auf ihrem Gerät)
function MissingConnector({ server, match, inactive, onClose }: { server: string; match?: string; inactive: boolean; onClose: () => void }) {
  const s = useStore()
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center">
      <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-line2 bg-pop px-4 py-2.5 text-[13px] shadow-[0_4px_16px_rgba(0,0,0,0.14)]">
        <span className="text-ink">
          {inactive
            ? `Diese Seite braucht den Connector „${server}“. Er ist eingerichtet, aber in diesem Projekt ausgeschaltet.`
            : `Verbinde „${server}“${match ? ` (${match})` : ''} mit deinem eigenen Konto, damit diese Seite ihre Daten zeigen kann.`}
        </span>
        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            onClose()
            s.openSettings('connectors')
          }}
        >
          {inactive ? 'In diesem Projekt einschalten' : 'Connector verbinden'}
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
              <span className="text-muted">{info.servers.length || info.fetch?.length ? state : 'Keine Connectors'}</span>
              {c && (info.servers.length > 0 || (info.fetch ?? []).length > 0) && (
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
                  {s.write.length
                    ? ` · Ändern: ${s.write
                        .map((t) => {
                          const k = toolKey(s.server, t)
                          return !c?.tools.includes(k) ? `${t} (nicht erlaubt)` : info.autoWrite && (c.autoWrite || c.alwaysWrite?.includes(k)) ? `${t} (ohne Rückfrage)` : `${t} (mit Rückfrage)`
                        })
                        .join(', ')}`
                    : ''}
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
            {(info.fetch ?? []).length > 0 && (
              <div>
                <div className="font-medium text-ink">Internet-Adressen</div>
                <div className="text-muted">
                  {(info.fetch ?? []).map((h) => (c?.hosts?.includes(h.host) || !c ? h.host : `${h.host} (nicht erlaubt)`)).join(', ')}
                </div>
              </div>
            )}
            {c?.allow && info.servers.length > 0 && <RefreshSetting info={info} onChanged={onChanged} />}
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
                        {e.server === 'downloads' ? `Datei · ${e.tool}` : e.server === 'fetch' ? `Internet · ${fetchToolLabel(e.tool)}` : e.server === 'ask' ? `Antwort · ${e.tool === 'claude-code' ? 'Claude Code' : e.tool}` : `${e.server} · ${e.tool}`}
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

/** Methode für Menschen: „abrufen“ statt GET */
const METHOD_LABELS: Record<string, string> = { GET: 'abrufen', HEAD: 'prüfen', POST: 'senden', PUT: 'ersetzen', PATCH: 'ändern', DELETE: 'löschen' }
const methodLabel = (m: string) => METHOD_LABELS[m] ?? m.toLowerCase()
/** „POST api.example.com“ (Protokoll, Bestätigung) → „api.example.com · senden“ */
const fetchToolLabel = (tool: string) => {
  const [m, h] = tool.split(' ')
  return `${h ?? ''} · ${methodLabel(m ?? '')}`
}

const REFRESH_CHOICES = [
  { min: 15, label: '15 Min.' },
  { min: 60, label: '1 Std.' },
  { min: 240, label: '4 Std.' }
]

/**
 * Geplantes Auffrischen: ausdrücklich einschalten (mit eigener Zustimmung, was dann ohne offene Seite passiert). Die App
 * wiederholt nur die beobachteten, lesenden Aufrufe und legt die Antworten in den verschlüsselten Speicher.
 */
function RefreshSetting({ info, onChanged }: { info: RuntimeInfo; onChanged: () => void }) {
  const current = info.consent?.refresh?.everyMin ?? null
  const [pick, setPick] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const set = async (everyMin: number | null) => {
    setBusy(true)
    await invoke('hub.runtime.setRefresh', info.artifactId, info.version, everyMin).catch(() => null)
    setBusy(false)
    setPick(null)
    onChanged()
  }
  return (
    <div>
      <div className="font-medium text-ink">Regelmäßig auffrischen</div>
      {current ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted">
            Alle {REFRESH_CHOICES.find((x) => x.min === current)?.label ?? `${current} Min.`} – {info.watched === 1 ? 'ein Aufruf' : `${info.watched} Aufrufe`}, auch wenn die Seite zu ist.
          </span>
          <Button size="sm" disabled={busy} onClick={() => void set(null)}>
            Ausschalten
          </Button>
        </div>
      ) : pick ? (
        <div className="flex flex-col gap-2 rounded-lg bg-hover px-3 py-2">
          <span className="text-ink">
            Die App ruft alle {REFRESH_CHOICES.find((x) => x.min === pick)?.label} die Daten ab, die diese Seite beobachtet ({info.watched === 1 ? 'ein Aufruf' : `${info.watched} Aufrufe`}) – nur
            lesend, über deine Connectors, solange die App läuft und auch ohne offene Seite. Beim Öffnen siehst du dann gleich den neuen Stand.
          </span>
          <div className="flex justify-end gap-2">
            <Button size="sm" disabled={busy} onClick={() => setPick(null)}>
              Abbrechen
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void set(pick)}>
              Erlauben
            </Button>
          </div>
        </div>
      ) : info.watched === 0 ? (
        <div className="text-muted">Die Seite beobachtet noch keine Daten. Öffne sie einmal, dann lässt sich das einschalten.</div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-muted">Aus · einschalten für</span>
          {REFRESH_CHOICES.map((x) => (
            <Button key={x.min} size="sm" onClick={() => setPick(x.min)}>
              {x.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Bestätigung eines schreibenden Aufrufs mit Vorschau dessen, was geschickt wird. */
function WriteConfirm({
  title,
  connector,
  description,
  tool,
  input,
  offerAuto,
  onDecide
}: {
  title: string
  connector: string
  description: string | null
  tool: string
  input: Record<string, unknown>
  /** Ändern ohne Nachfrage ist erlaubt: Häkchen „künftig ohne Nachfrage“ anbieten */
  offerAuto: boolean
  onDecide: (a: 'once' | 'always' | null) => void
}) {
  const [always, setAlways] = useState(false)
  const entries = Object.entries(input)
  const show = (v: unknown) => {
    const t = typeof v === 'string' ? v : JSON.stringify(v, null, 2)
    return t.length > 600 ? `${t.slice(0, 600)} …` : t
  }
  return (
    <Modal
      title="Änderung bestätigen"
      onClose={() => onDecide(null)}
      width={520}
      footer={
        <div className="flex items-center justify-between gap-2">
          {offerAuto ? (
            <label className="flex items-center gap-2 text-[12.5px] text-muted">
              <Checkbox checked={always} label="Änderungen dieser Seite künftig ohne Nachfrage" onChange={setAlways} />
              Änderungen dieser Seite künftig ohne Nachfrage
            </label>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button onClick={() => onDecide(null)}>Abbrechen</Button>
            <Button variant="primary" onClick={() => onDecide(offerAuto && always ? 'always' : 'once')} data-autofocus>
              Ausführen
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <p className="text-muted">
          „{title}“ möchte in {connector} etwas ändern: <span className="text-ink">{description ?? tool}</span>
        </p>
        {entries.length ? (
          <dl className="flex max-h-72 flex-col gap-2 overflow-y-auto rounded-lg border border-line2 p-3">
            {entries.map(([k, v]) => (
              <div key={k} className="flex flex-col gap-0.5">
                <dt className="text-[12px] text-muted">{k}</dt>
                <dd className="whitespace-pre-wrap break-words text-ink">{show(v)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-muted">Ohne weitere Angaben.</p>
        )}
      </div>
    </Modal>
  )
}
