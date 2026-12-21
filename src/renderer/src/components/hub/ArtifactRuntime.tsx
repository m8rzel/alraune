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
import { t, tn } from '@shared/i18n'

// English labels; translated where shown
const STATUS_LABELS: Record<string, string> = {
  ok: 'read',
  write: 'changed',
  confirm_required: 'not confirmed',
  cache: 'saved state',
  consent_denied: 'not allowed',
  server_not_connected: 'connector missing',
  blocked: 'blocked in the project',
  write_not_allowed: 'changes not allowed',
  not_declared: 'not declared',
  rate_limited: 'too many calls',
  too_large: 'response too large',
  timeout: 'no response',
  tool_error: 'tool error',
  unavailable: 'unreachable',
  cancelled: 'cancelled',
  not_granted: 'not available',
  invalid_request: 'invalid request',
  secret_missing: 'secret missing'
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
        r = (await askConsent()) ? await run() : { ok: false, code: 'consent_denied', message: t('Access was denied') }
        // Abgelehnt oder Teil abgewählt: der zweite Versuch kann erneut „fehlt“ melden – nicht noch einmal fragen
        if (!r.ok && r.code === 'consent_required') r = { ok: false, code: 'consent_denied', message: t('Access was denied') }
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
        if (!answer) return { ok: false, code: 'consent_denied', message: t('The change was not confirmed') }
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
          connector={confirming.server === 'fetch' ? t('“{host}”', { host: confirming.tool.split(' ')[1] ?? '' }) : (info?.servers.find((s) => s.server === confirming.server)?.connector ?? confirming.server)}
          description={
            confirming.server === 'fetch'
              ? t('{action} data', { action: methodLabel(confirming.tool.split(' ')[0] ?? '') })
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
  const all = info.servers.flatMap((s) => s.tools.map((tool) => toolKey(s.server, tool)))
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
      title={t('Allow live data?')}
      onClose={() => !busy && void done(false)}
      width={500}
      footer={
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={() => void done(false)}>
            {t('Decline')}
          </Button>
          <Button variant="primary" disabled={busy || nothing} onClick={() => void done(true)} data-autofocus>
            {t('Allow')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-[13px]">
        {info.servers.length > 0 && (
          <p className="text-muted">
            {writeTo.size
              ? t('“{title}” wants to read and change data through your connectors. The page only gets the responses, never your credentials.', { title })
              : t('“{title}” wants to read data through your connectors. The page only gets the responses, never your credentials.', { title })}{' '}
            {writeTo.size ? (silent ? t('Changes run without asking and are logged.') : t('Each change shows you first what will be sent.')) : t('It can’t change anything.')}
          </p>
        )}
        {canAsk && (
          <label className="flex items-start gap-2 rounded-lg border border-line2 p-3">
            <Checkbox checked={ask} label={t('Allow generating answers')} onChange={setAsk} />
            <span className="flex min-w-0 flex-col">
              <span className="text-ink">{t('Generate short answers with {harness}', { harness: harnessName })}</span>
              <span className="text-[12px] text-muted">
                {t(
                  'The page sends text to {harness} on this Mac and gets the answer, without tools, without access to your files, without memory. It runs on your own account and counts toward your quota (at most 6 per minute, 60 per day).',
                  { harness: harnessName }
                )}
              </span>
            </span>
          </label>
        )}
        {crossing && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">
            {t('Warning: the page reads from {from} and writes to {to}. This way data can move from one service to another.', { from: [...readFrom].join(', '), to: [...writeTo].join(', ') })}
          </p>
        )}
        {info.askAgain === 'author' && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">
            {info.author
              ? t('The page was changed by {author} since you agreed. Please check it before you let it read again.', { author: info.author })
              : t('The page was changed by someone else since you agreed. Please check it before you let it read again.')}
          </p>
        )}
        {info.askAgain === 'account' && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">{t('Someone else agreed on this device so far. Each person decides for themselves.')}</p>
        )}
        {info.askAgain === 'connector' && (
          <p className="rounded-lg bg-hover px-3 py-2 text-ink">{t('A different connector is used since you agreed. Please confirm it.')}</p>
        )}
        {info.author && <p className="text-[12px] text-muted">{info.fromTeam ? t('Last changed by {author}.', { author: info.author }) : t('Last changed by {author} on this device.', { author: info.author })}</p>}
        {info.servers.map((s) => (
          <div key={s.server} className="rounded-lg border border-line2 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-medium text-ink">{s.connector ?? s.server}</span>
              <span className="text-[12px] text-muted">{s.connector ? t('connected') : t('not connected in this project')}</span>
            </div>
            <div className="flex flex-col gap-1.5">
              {s.tools.map((tool) => {
                const k = toolKey(s.server, tool)
                return (
                  <label key={k} className="flex items-center gap-2">
                    <Checkbox checked={picked.has(k)} label={t('Allow {name}', { name: tool })} onChange={(v) => toggle(k, v)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-ink">{s.descriptions[tool] ?? tool}</span>
                      {s.descriptions[tool] && <span className="truncate text-[11.5px] text-muted">{tool} · {t('read', undefined, 'access')}</span>}
                    </span>
                  </label>
                )
              })}
              {s.write.map((tool) => {
                const k = toolKey(s.server, tool)
                return (
                  <label key={k} className="flex items-center gap-2">
                    <Checkbox checked={picked.has(k)} label={t('Allow {name}', { name: tool })} onChange={(v) => toggle(k, v)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-ink">{s.descriptions[tool] ?? tool}</span>
                      <span className="truncate text-[11.5px] text-muted">{tool} · {silent ? t('changes data, without asking') : t('changes data, asks on every call')}</span>
                    </span>
                  </label>
                )
              })}
            </div>
          </div>
        ))}
        {(info.fetch ?? []).length > 0 && (
          <div className="rounded-lg border border-line2 p-3">
            <div className="mb-2 font-medium text-ink">{t('Internet addresses')}</div>
            <p className="mb-2 text-[12px] text-muted">
              {t('The page fetches these addresses through the app. Secrets from your vault are only inserted there and redacted in the responses; the page never sees them.')}
            </p>
            <div className="flex flex-col gap-1.5">
              {(info.fetch ?? []).map((h) => {
                const writes = h.methods.filter((m) => m !== 'GET' && m !== 'HEAD')
                return (
                  <label key={h.host} className="flex items-start gap-2">
                    <Checkbox checked={hosts.has(h.host)} label={t('Allow {name}', { name: h.host })} onChange={(v) => toggleHost(h.host, v)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-ink">{h.host}</span>
                      <span className="truncate text-[11.5px] text-muted">
                        {h.paths.join(', ')} ·{' '}
                        {writes.length
                          ? silent
                            ? t('read, also {actions} (without asking)', { actions: writes.map(methodLabel).join(', ') })
                            : t('read, also {actions} (asks on every call)', { actions: writes.map(methodLabel).join(', ') })
                          : t('read only')}
                      </span>
                      {h.secrets.length > 0 && (
                        <span className="text-[11.5px] text-muted">
                          {h.missing.length
                            ? t('Uses {secrets}, still missing: {missing} (Settings › Live pages)', { secrets: h.secrets.join(', '), missing: h.missing.join(', ') })
                            : t('Uses {secrets}', { secrets: h.secrets.join(', ') })}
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
            <Checkbox checked={autoWrite} label={t('Allow changes by this page without asking')} onChange={setAutoWrite} />
            <span className="flex min-w-0 flex-col">
              <span className="text-ink">{t('Allow changes by this page without asking')}</span>
              <span className="text-[12px] text-muted">{t('The changes allowed above run without confirmation per call. Every call is logged under “Live”.')}</span>
            </span>
          </label>
        )}
        <p className="text-[12px] text-muted">{t('You can withdraw your consent at any time via “Live” at the top of the page.')}</p>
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
            ? t('This page needs the connector “{server}”. It is set up but turned off in this project.', { server })
            : match
              ? t('Connect “{server}” ({match}) with your own account so this page can show its data.', { server, match })
              : t('Connect “{server}” with your own account so this page can show its data.', { server })}
        </span>
        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            onClose()
            s.openSettings('connectors')
          }}
        >
          {inactive ? t('Turn on in this project') : t('Connect connector')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('Later')}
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
  const state = !c ? t('Not asked yet') : c.allow ? t('Allowed {ago}', { ago: agoShort(c.at) }) : t('Declined {ago}', { ago: agoShort(c.at) })
  return (
    <>
      <button
        type="button"
        aria-label={t('Live data')}
        data-tip={info.servers.length ? t('This page reads data from your connectors') : info.store ? t('This page stores its own data') : t('This page can save files')}
        onClick={() => setOpen(true)}
        className="flex h-8 items-center gap-1.5 rounded-lg border border-line2 bg-pop px-2.5 text-[12.5px] text-ink shadow-[0_2px_8px_rgba(0,0,0,0.12)] hover:bg-hover"
      >
        <Radio size={14} /> {t('Live')}
      </button>
      {open && (
        <Modal title={`${t('Live data')} · ${title}`} onClose={() => setOpen(false)} width={520}>
          <div className="flex flex-col gap-4 text-[13px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">{info.servers.length || info.fetch?.length ? state : t('No connectors')}</span>
              {c && (info.servers.length > 0 || (info.fetch ?? []).length > 0) && (
                <Button
                  size="sm"
                  onClick={async () => {
                    if (!(await confirmDialog(t('The page will ask again on the next call. Saved responses will be deleted.'), { title: t('Withdraw consent'), confirmLabel: t('Withdraw') }))) return
                    await invoke('hub.runtime.revoke', info.artifactId).catch(() => undefined)
                    onChanged()
                    setOpen(false)
                  }}
                >
                  {t('Withdraw consent')}
                </Button>
              )}
            </div>
            {info.servers.map((s) => (
              <div key={s.server}>
                <div className="font-medium text-ink">
                  {s.connector ?? s.server} <span className="font-normal text-muted">{s.connector ? '' : `· ${t('not connected')}`}</span>
                </div>
                <div className="text-muted">
                  {t('Read: {tools}', { tools: s.tools.map((tool) => (c?.tools.includes(toolKey(s.server, tool)) || !c ? tool : t('{name} (deselected)', { name: tool }))).join(', ') })}
                  {s.write.length
                    ? ` · ${t('Change: {tools}', {
                        tools: s.write
                          .map((tool) => {
                            const k = toolKey(s.server, tool)
                            return !c?.tools.includes(k)
                              ? t('{name} (not allowed)', { name: tool })
                              : info.autoWrite && (c.autoWrite || c.alwaysWrite?.includes(k))
                                ? t('{name} (without asking)', { name: tool })
                                : t('{name} (with confirmation)', { name: tool })
                          })
                          .join(', ')
                      })}`
                    : ''}
                </div>
              </div>
            ))}
            {info.store && (
              <div>
                <div className="font-medium text-ink">{t('Page storage')}</div>
                <div className="text-muted">
                  {Object.keys(info.store.rules).length
                    ? tn(
                        Object.keys(info.store.rules).length,
                        'The page creates its own entries; they stay with this page and sync across your devices · own rules for one collection.',
                        'The page creates its own entries; they stay with this page and sync across your devices · own rules for {count} collections.'
                      )
                    : t('The page creates its own entries; they stay with this page and sync across your devices.')}
                </div>
              </div>
            )}
            {(info.fetch ?? []).length > 0 && (
              <div>
                <div className="font-medium text-ink">{t('Internet addresses')}</div>
                <div className="text-muted">
                  {(info.fetch ?? []).map((h) => (c?.hosts?.includes(h.host) || !c ? h.host : t('{name} (not allowed)', { name: h.host }))).join(', ')}
                </div>
              </div>
            )}
            {c?.allow && info.servers.length > 0 && <RefreshSetting info={info} onChanged={onChanged} />}
            {info.downloads && (
              <div>
                <div className="font-medium text-ink">{t('Saving files')}</div>
                <div className="text-muted">{t('Only through the save dialog; you choose the location each time.')}</div>
              </div>
            )}
            <div>
              <div className="mb-1 font-medium text-ink">{t('Recent calls')}</div>
              {!log ? (
                <Spinner />
              ) : !log.length ? (
                <div className="text-muted">{t('None yet.')}</div>
              ) : (
                <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
                  {log.slice(0, 30).map((e, i) => (
                    <li key={i} className="flex justify-between gap-3">
                      <span className="truncate text-ink">
                        {e.server === 'downloads' ? `${t('File', undefined, 'kind')} · ${e.tool}` : e.server === 'fetch' ? `${t('Internet')} · ${fetchToolLabel(e.tool)}` : e.server === 'ask' ? `${t('Answer', undefined, 'ask log')} · ${e.tool === 'claude-code' ? 'Claude Code' : e.tool}` : `${e.server} · ${e.tool}`}
                      </span>
                      <span className="flex-none text-muted">
                        {STATUS_LABELS[e.status] ? t(STATUS_LABELS[e.status], undefined, 'call status') : e.status} · {agoShort(e.at)}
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
const METHOD_LABELS: Record<string, string> = { GET: 'fetch', HEAD: 'check', POST: 'send', PUT: 'replace', PATCH: 'change', DELETE: 'delete' }
const methodLabel = (m: string) => (METHOD_LABELS[m] ? t(METHOD_LABELS[m], undefined, 'http method') : m.toLowerCase())
/** „POST api.example.com“ (Protokoll, Bestätigung) → „api.example.com · senden“ */
const fetchToolLabel = (tool: string) => {
  const [m, h] = tool.split(' ')
  return `${h ?? ''} · ${methodLabel(m ?? '')}`
}

const REFRESH_CHOICES = [
  { min: 15, label: '15 min' },
  { min: 60, label: '1 hr' },
  { min: 240, label: '4 hr' }
]
const refreshLabel = (min: number) => {
  const c = REFRESH_CHOICES.find((x) => x.min === min)
  return c ? t(c.label) : t('{n} min', { n: min })
}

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
      <div className="font-medium text-ink">{t('Refresh regularly')}</div>
      {current ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted">
            {tn(info.watched, 'Every {every}, one call, even when the page is closed.', 'Every {every}, {count} calls, even when the page is closed.', { every: refreshLabel(current) })}
          </span>
          <Button size="sm" disabled={busy} onClick={() => void set(null)}>
            {t('Turn off')}
          </Button>
        </div>
      ) : pick ? (
        <div className="flex flex-col gap-2 rounded-lg bg-hover px-3 py-2">
          <span className="text-ink">
            {tn(
              info.watched,
              'Every {every}, the app fetches the data this page watches (one call), read-only, through your connectors, as long as the app runs and even without the page open. When you open it, you see the new state right away.',
              'Every {every}, the app fetches the data this page watches ({count} calls), read-only, through your connectors, as long as the app runs and even without the page open. When you open it, you see the new state right away.',
              { every: refreshLabel(pick) }
            )}
          </span>
          <div className="flex justify-end gap-2">
            <Button size="sm" disabled={busy} onClick={() => setPick(null)}>
              {t('Cancel')}
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void set(pick)}>
              {t('Allow')}
            </Button>
          </div>
        </div>
      ) : info.watched === 0 ? (
        <div className="text-muted">{t('The page doesn’t watch any data yet. Open it once, then you can turn this on.')}</div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-muted">{t('Off · turn on for')}</span>
          {REFRESH_CHOICES.map((x) => (
            <Button key={x.min} size="sm" onClick={() => setPick(x.min)}>
              {t(x.label)}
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
    const text = typeof v === 'string' ? v : JSON.stringify(v, null, 2)
    return text.length > 600 ? `${text.slice(0, 600)} …` : text
  }
  return (
    <Modal
      title={t('Confirm change')}
      onClose={() => onDecide(null)}
      width={520}
      footer={
        <div className="flex items-center justify-between gap-2">
          {offerAuto ? (
            <label className="flex items-center gap-2 text-[12.5px] text-muted">
              <Checkbox checked={always} label={t('Allow future changes by this page without asking')} onChange={setAlways} />
              {t('Allow future changes by this page without asking')}
            </label>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button onClick={() => onDecide(null)}>{t('Cancel')}</Button>
            <Button variant="primary" onClick={() => onDecide(offerAuto && always ? 'always' : 'once')} data-autofocus>
              {t('Run')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <p className="text-muted">
          {t('“{title}” wants to change something in {connector}:', { title, connector })} <span className="text-ink">{description ?? tool}</span>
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
          <p className="text-muted">{t('No further details.')}</p>
        )}
      </div>
    </Modal>
  )
}
