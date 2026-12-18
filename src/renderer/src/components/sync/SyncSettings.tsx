// Einstellungen → Speicherort & Schlüssel: wo Geteiltes liegt (Nur lokal / Eigener Server / gehostete Cloud),
// Anmeldung, Personen-Schlüssel (Wiederherstellung, Kopplung), Geräte und welche Projekte abgeglichen werden.
// „Nur lokal“ ist der Standard: dann gibt es hier nichts weiter zu tun und keine Verbindung.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, Cloud, Copy, FileDown, HardDrive, KeyRound, Laptop, Link2, RefreshCw, Server, Trash2 } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import type { StorageMode, SyncStatus } from '@shared/api/sync'
import { act, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { confirmDialog } from '../controls'
import { Button, ProjectIcon, Spinner, Switch, inputCls, textareaCls } from '../ui'

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-b border-line-soft py-4 last:border-0 @[600px]:flex-row @[600px]:items-start @[600px]:gap-6">
      <div className="flex flex-none flex-col gap-0.5 @[600px]:w-[180px]">
        <span className="text-[14px] font-medium">{label}</span>
        {hint && <span className="text-[13px] leading-normal text-muted">{hint}</span>}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

const MODES: { id: StorageMode; label: string; hint: string; icon: ReactNode }[] = [
  { id: 'local', label: 'Nur lokal', hint: 'Alles bleibt auf diesem Gerät. Kein Konto, keine Verbindung.', icon: <HardDrive size={16} /> },
  { id: 'server', label: 'Eigener Server', hint: 'Dein Server, z. B. im Büro oder bei deinem Hoster. Ohne Grenzen.', icon: <Server size={16} /> },
  { id: 'cloud', label: `${PRODUCT_NAME} Cloud`, hint: 'Bei uns gehostet, mit Abo. Ende-zu-Ende verschlüsselt.', icon: <Cloud size={16} /> }
]

function ModePicker({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const [pick, setPick] = useState<StorageMode>(st.storage.mode)
  const [url, setUrl] = useState(st.storage.url ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => setPick(st.storage.mode), [st.storage.mode])

  const apply = async (mode: StorageMode) => {
    if (mode === 'local' && st.storage.mode !== 'local' && st.phase !== 'signed_out') {
      const ok = await confirmDialog('Dieses Gerät trennt sich vom Server. Alle Projekte, Chats und Dateien auf diesem Gerät bleiben vollständig erhalten. Auf dem Server und auf deinen anderen Geräten ändert sich nichts.', {
        title: 'Zurück zu „Nur lokal“?',
        confirmLabel: 'Trennen'
      })
      if (!ok) return setPick(st.storage.mode)
    }
    setBusy(true)
    const r = await act('sync.setStorage', { mode, url: mode === 'server' ? url : null })
    setBusy(false)
    if (r) onChange()
    else setPick(st.storage.mode)
  }

  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="Speicherort für Geteiltes" className="grid grid-cols-1 gap-2 @[560px]:grid-cols-3">
        {MODES.map((m) => {
          const disabled = m.id === 'cloud' && !st.cloudAvailable
          return (
            <button
              key={m.id}
              role="radio"
              aria-checked={pick === m.id}
              disabled={disabled}
              onClick={() => {
                setPick(m.id)
                if (m.id !== 'server' && m.id !== st.storage.mode) void apply(m.id)
              }}
              className={cx(
                'flex min-w-0 flex-col gap-1 rounded-xl border-2 p-3 text-left disabled:cursor-default disabled:opacity-55',
                pick === m.id ? 'border-accent bg-hover' : 'border-line2 enabled:hover:border-line3'
              )}
            >
              <span className="flex items-center gap-2 text-[13.5px] font-medium">
                <span className="text-muted">{m.icon}</span>
                {m.label}
              </span>
              <span className="text-[12px] leading-snug text-muted">{disabled ? 'Startet bald. Bis dahin: Nur lokal oder eigener Server.' : m.hint}</span>
            </button>
          )
        })}
      </div>
      {pick === 'server' && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            void apply('server')
          }}
        >
          <span className="text-[13px] font-medium text-ink2">Adresse des Servers</span>
          <div className="flex gap-2">
            <input className={inputCls} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://sync.example.com" autoFocus={st.storage.mode !== 'server'} spellCheck={false} />
            <Button type="submit" variant="primary" disabled={busy || !url.trim() || (st.storage.mode === 'server' && url.trim() === st.storage.url)}>
              {busy ? <Spinner /> : null} Verbinden
            </Button>
          </div>
          <span className="text-xs text-muted">Einen eigenen Server richtest du mit Docker in wenigen Minuten ein – die Anleitung liegt dem Server bei.</span>
        </form>
      )}
    </div>
  )
}

function SignIn({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const [email, setEmail] = useState(st.email ?? '')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true)
    await f()
    setBusy(false)
    onChange()
  }
  if (st.phase === 'code_sent')
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void run(() => act('sync.verifyCode', code))
        }}
      >
        <span className="text-[13.5px]">Wir haben einen Code an {st.email} geschickt.</span>
        <div className="flex gap-2">
          <input className={cx(inputCls, 'max-w-[200px] font-mono tracking-widest')} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code" inputMode="numeric" autoFocus />
          <Button type="submit" variant="primary" disabled={busy || code.replace(/\s/g, '').length < 6}>
            Anmelden
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void run(() => act('sync.requestCode', st.email ?? email))}>
            Neuen Code schicken
          </Button>
        </div>
      </form>
    )
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        void run(() => act('sync.requestCode', email))
      }}
    >
      <span className="text-[13.5px] text-text2">Melde dich mit deiner E-Mail-Adresse an. Ein Passwort gibt es nicht.</span>
      <div className="flex gap-2">
        <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
        <Button type="submit" variant="primary" disabled={busy || !email.includes('@')}>
          Code schicken
        </Button>
      </div>
    </form>
  )
}

/** Drei zufällige Stellen zum Abfragen */
function pickCheck(): number[] {
  const all = Array.from({ length: 24 }, (_, i) => i)
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[all[i], all[j]] = [all[j], all[i]]
  }
  return all.slice(0, 3).sort((a, b) => a - b)
}

function KeySetup({ onChange }: { onChange: () => void }) {
  const [words, setWords] = useState<string[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const check = useMemo(() => (checking ? pickCheck() : []), [checking])
  const [busy, setBusy] = useState(false)
  // Verlassen der Seite verwirft den noch nicht bestätigten Schlüssel
  useEffect(() => () => void invoke('sync.cancelKey').catch(() => undefined), [])

  if (!words)
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] leading-relaxed text-text2">
          Alles, was du teilst oder abgleichst, wird auf deinem Gerät verschlossen. Dafür bekommst du einen Schlüssel. Zum Wiederherstellen gibt es ihn einmal als 24 Wörter – zum
          Aufschreiben oder Ausdrucken.
        </p>
        <Button
          variant="primary"
          className="self-start"
          onClick={async () => {
            const r = await act('sync.createKey')
            if (r) setWords(r.words)
          }}
        >
          <KeyRound size={14} /> Schlüssel erzeugen
        </Button>
      </div>
    )

  if (checking)
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          const r = await act('sync.confirmKey', Object.fromEntries(check.map((i) => [i, answers[i] ?? ''])))
          setBusy(false)
          if (r) {
            toast.success('Schlüssel eingerichtet')
            onChange()
          }
        }}
      >
        <span className="text-[13.5px] text-text2">Zur Kontrolle: Welche Wörter stehen an diesen Stellen?</span>
        <div className="flex flex-wrap gap-2">
          {check.map((i) => (
            <label key={i} className="flex items-center gap-2 text-[13px]">
              <span className="w-6 text-right text-muted">{i + 1}.</span>
              <input className={cx(inputCls, 'w-[150px] font-mono')} value={answers[i] ?? ''} onChange={(e) => setAnswers({ ...answers, [i]: e.target.value })} spellCheck={false} autoComplete="off" />
            </label>
          ))}
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy || check.some((i) => !answers[i]?.trim())}>
            {busy ? <Spinner /> : <Check size={14} />} Bestätigen
          </Button>
          <Button type="button" variant="ghost" onClick={() => setChecking(false)}>
            Wörter noch einmal zeigen
          </Button>
        </div>
      </form>
    )

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl border border-line2 bg-surface p-3 @[520px]:grid-cols-3" aria-label="Wiederherstellungs-Wörter">
        {words.map((w, i) => (
          <span key={i} className="flex gap-2 py-0.5 font-mono text-[13px]">
            <span className="w-5 text-right text-faint">{i + 1}</span>
            {w}
          </span>
        ))}
      </div>
      <p className="rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
        Ohne diese Wörter und ohne ein eingerichtetes Gerät sind deine Daten auf dem Server verloren – niemand kann sie wiederherstellen. Dein Gerät speichert die Wörter nicht.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void act('sync.saveRecoveryPdf').then((ok) => ok && toast.success('Kit gesichert – am besten ausdrucken und die Datei danach löschen'))}>
          <FileDown size={14} /> Als PDF sichern
        </Button>
        <Button variant="primary" onClick={() => setChecking(true)}>
          Ich habe sie aufgeschrieben
        </Button>
      </div>
    </div>
  )
}

function NeedsKey({ onChange }: { onChange: () => void }) {
  const [mode, setMode] = useState<'pair' | 'words' | null>(null)
  const [pair, setPair] = useState<{ text: string; qr: string } | null>(null)
  const [pairCode, setPairCode] = useState<string | null>(null)
  const [pairConfirmed, setPairConfirmed] = useState(false)
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!pair) return
    let stop = false
    const tick = async () => {
      if (stop) return
      const r = await invoke('sync.pairPoll').catch((e: unknown) => {
        toast.error(e instanceof Error ? e.message : 'Kopplung fehlgeschlagen')
        setPair(null)
        return null
      })
      if (!r) return
      if (r.code) setPairCode(r.code)
      if (r.done) {
        toast.success('Gerät gekoppelt')
        onChange()
      } else if (!stop) setTimeout(tick, 2000)
    }
    const t = setTimeout(tick, 2000)
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [pair, onChange])
  useEffect(() => () => void invoke('sync.pairCancel').catch(() => undefined), [])

  if (mode === 'pair' && pair)
    return (
      <div className="flex items-start gap-5">
        <img src={pair.qr} alt="Kopplungs-Code als QR-Code" className="h-[150px] w-[150px] flex-none rounded-lg border border-line2 bg-white p-1" />
        <div className="flex min-w-0 flex-col gap-2 text-[13.5px]">
          <span>Öffne auf einem eingerichteten Gerät Einstellungen → Speicherort & Schlüssel → „Gerät hinzufügen“ und füge diesen Text ein:</span>
          <div className="flex gap-2">
            <input readOnly className={cx(inputCls, 'font-mono text-[12px]')} value={pair.text} onFocus={(e) => e.currentTarget.select()} />
            <Button onClick={() => void navigator.clipboard.writeText(pair.text).then(() => toast.success('Kopiert'))}>
              <Copy size={13} /> Kopieren
            </Button>
          </div>
          {pairCode ? (
            <>
              <span>
                Beide Geräte zeigen jetzt einen Code. Stimmt er mit dem anderen Gerät überein?{' '}
                <strong className="font-mono text-[15px] tracking-wider">{pairCode}</strong>
              </span>
              {pairConfirmed ? (
                <span className="flex items-center gap-2 text-muted">
                  <Spinner /> Wartet auf die Freigabe am anderen Gerät …
                </span>
              ) : (
                <div className="flex gap-2">
                  <Button variant="primary" onClick={() => void act('sync.pairConfirm').then((ok) => ok && setPairConfirmed(true))}>
                    Code stimmt überein
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      void invoke('sync.pairCancel').catch(() => undefined)
                      setPair(null)
                      setMode(null)
                    }}
                  >
                    Stimmt nicht – abbrechen
                  </Button>
                </div>
              )}
            </>
          ) : (
            <span className="flex items-center gap-2 text-muted">
              <Spinner /> Wartet, bis das andere Gerät den Text hat …
            </span>
          )}
        </div>
      </div>
    )

  if (mode === 'words')
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          const r = await act('sync.restore', words)
          setBusy(false)
          if (r) {
            setWords('')
            toast.success('Schlüssel wiederhergestellt')
            onChange()
          }
        }}
      >
        <textarea className={cx(textareaCls, 'h-[96px] font-mono text-[13px]')} value={words} onChange={(e) => setWords(e.target.value)} placeholder="Die 24 Wörter, durch Leerzeichen getrennt" spellCheck={false} autoComplete="off" autoFocus />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy || words.trim().split(/\s+/).length < 24}>
            {busy ? <Spinner /> : null} Wiederherstellen
          </Button>
          <Button type="button" variant="ghost" onClick={() => setMode(null)}>
            Zurück
          </Button>
        </div>
      </form>
    )

  return (
    <div className="flex flex-col gap-3">
      <span className="text-[13.5px] text-text2">Dein Konto hat schon einen Schlüssel. Hol ihn auf dieses Gerät:</span>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={async () => {
            const p = await act('sync.pairStart')
            if (p) {
              setPairCode(null)
              setPairConfirmed(false)
              setPair(p)
              setMode('pair')
            }
          }}
        >
          <Laptop size={14} /> Mit einem anderen Gerät koppeln
        </Button>
        <Button onClick={() => setMode('words')}>
          <KeyRound size={14} /> Wiederherstellungs-Wörter eingeben
        </Button>
      </div>
    </div>
  )
}

function AddDevice() {
  const [text, setText] = useState('')
  const [code, setCode] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [busy, setBusy] = useState(false)
  const reset = () => {
    setText('')
    setCode(null)
    setWaiting(false)
  }
  // Nach dem Einfügen: warten, bis das neue Gerät seine Zufallszahl aufgedeckt hat – erst dann gibt es den Code
  useEffect(() => {
    if (!waiting) return
    let stop = false
    const tick = async () => {
      if (stop) return
      const r = await invoke('sync.pairInspect', text).catch((e: unknown) => {
        toast.error(e instanceof Error ? e.message : 'Kopplung fehlgeschlagen')
        setWaiting(false)
        return null
      })
      if (!r || stop) return
      if (r.code) {
        setCode(r.code)
        setWaiting(false)
      } else setTimeout(tick, 1500)
    }
    const t = setTimeout(tick, 1500)
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [waiting, text])
  if (waiting)
    return (
      <div className="flex items-center gap-3 text-[13.5px] text-muted">
        <Spinner /> Wartet auf das neue Gerät …
        <Button variant="ghost" onClick={reset}>
          Abbrechen
        </Button>
      </div>
    )
  if (code)
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-line2 p-3 text-[13.5px]">
        <span>
          Zeigt das neue Gerät denselben Code? <strong className="font-mono text-[15px] tracking-wider">{code}</strong>
        </span>
        <span className="text-[12.5px] text-muted">Nur freigeben, wenn er genau übereinstimmt – sonst hat jemand den Text verändert.</span>
        <div className="flex gap-2">
          <Button
            variant="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              const ok = await act('sync.pairApprove', text)
              setBusy(false)
              if (ok) {
                toast.success('Freigegeben – das neue Gerät richtet sich jetzt ein')
                reset()
              }
            }}
          >
            Code stimmt, freigeben
          </Button>
          <Button variant="ghost" onClick={reset}>
            Abbrechen
          </Button>
        </div>
      </div>
    )
  return (
    <form
      className="flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        setBusy(true)
        const r = await act('sync.pairInspect', text)
        setBusy(false)
        if (!r) return
        if (r.code) setCode(r.code)
        else setWaiting(true)
      }}
    >
      <input className={cx(inputCls, 'font-mono text-[12px]')} value={text} onChange={(e) => setText(e.target.value)} placeholder="Kopplungs-Text vom neuen Gerät einfügen" spellCheck={false} />
      <Button type="submit" disabled={!text.trim() || busy}>
        <Link2 size={13} /> Gerät hinzufügen
      </Button>
    </form>
  )
}

function Devices() {
  const devs = useApi('sync.devices', [], (e) => e.type === 'sync.updated')
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col">
        {devs.error && <span className="text-[13px] text-muted">Geräte konnten nicht geladen werden.</span>}
        {devs.data?.map((d) => (
          <div key={d.id} className="flex items-center gap-2.5 border-b border-line-soft py-1.5 last:border-0">
            <Laptop size={15} className="flex-none text-muted" />
            <span className="min-w-0 flex-1 truncate text-[14px]">
              {d.name}
              {d.current && <span className="ml-2 text-[12px] text-muted">dieses Gerät</span>}
            </span>
            {!d.current && (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const ok = await confirmDialog(`„${d.name}“ verliert den Zugang zum Server. Was auf dem Gerät liegt, bleibt dort.`, { title: 'Gerät entfernen?', confirmLabel: 'Entfernen', danger: true })
                  if (ok && (await act('sync.removeDevice', d.id))) devs.reload()
                }}
              >
                <Trash2 size={13} /> Entfernen
              </Button>
            )}
          </div>
        ))}
      </div>
      <AddDevice />
    </div>
  )
}

function Ready({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const s = useStore()
  const synced = new Set(st.projects.map((p) => p.id))
  const [busy, setBusy] = useState(false)
  // Archivierte nur, solange sie abgeglichen werden (sonst ließen sie sich nicht mehr ausschalten)
  const projects = (s.projects ?? []).filter((p) => !p.archived || synced.has(p.id))
  const [switching, setSwitching] = useState<string | null>(null)
  return (
    <>
      <Row label="Konto" hint="Die Kennung deines Schlüssels – zum Vergleichen mit Kollegen.">
        <div className="flex flex-col gap-1 text-[14px]">
          <span>{st.email}</span>
          <span className="font-mono text-[12.5px] text-muted">{st.identityId}</span>
          <Button
            size="sm"
            variant="ghost"
            className="mt-1 self-start"
            onClick={async () => {
              const ok = await confirmDialog('Dieses Gerät meldet sich ab und vergisst seinen Schlüssel. Alles auf diesem Gerät bleibt erhalten. Zum erneuten Anmelden brauchst du ein anderes Gerät oder die 24 Wörter.', {
                title: 'Abmelden?',
                confirmLabel: 'Abmelden'
              })
              if (ok && (await act('sync.signOut'))) onChange()
            }}
          >
            Abmelden
          </Button>
        </div>
      </Row>
      <Row label="Geräte">
        <Devices />
      </Row>
      <Row label="Abgleich" hint="Projekte, die du hier einschaltest, erscheinen auf deinen anderen Geräten – verschlüsselt.">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[13px] text-text2">
            <span className={cx('h-2 w-2 rounded-full', st.error ? 'bg-warn' : st.online ? 'bg-ok' : 'bg-line3')} />
            <span className="min-w-0 flex-1 truncate">
              {st.error ?? (st.lastSyncAt ? `Zuletzt abgeglichen ${new Date(st.lastSyncAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : 'Noch nicht abgeglichen')}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await act('sync.now')
                setBusy(false)
              }}
            >
              <RefreshCw size={13} className={busy ? 'animate-spin' : undefined} /> Jetzt abgleichen
            </Button>
          </div>
          <div className="flex flex-col">
            {projects.map((p) => (
              <div key={p.id} className="flex items-center gap-2.5 border-b border-line-soft py-1.5 last:border-0">
                <ProjectIcon id={p.id} name={p.name} color={p.color} size={20} />
                <span className="min-w-0 flex-1 truncate text-[14px]">{p.name}</span>
                <Switch
                  checked={synced.has(p.id)}
                  disabled={switching !== null}
                  label={`${p.name} auf meinen Geräten`}
                  onChange={(on) => {
                    setSwitching(p.id)
                    void act('sync.setProject', p.id, on).finally(() => {
                      setSwitching(null)
                      onChange()
                    })
                  }}
                />
              </div>
            ))}
          </div>
          <span className="text-[12px] text-muted">Mit geht: Projekt, Chats und Nachrichten. Nie dabei: Dateien aus deinen Ordnern, Logins, Schlüssel und lokale Pfade.</span>
        </div>
      </Row>
    </>
  )
}

export function SyncSettings() {
  const st = useApi('sync.status', [], (e) => e.type === 'sync.updated')
  const reload = st.reload
  if (!st.data) return <Spinner />
  const d = st.data
  return (
    <div className="@container">
      <Row label="Speicherort für Geteiltes" hint="Standard ist „Nur lokal“. Teilen und Abgleichen sind immer eine bewusste Entscheidung.">
        <ModePicker st={d} onChange={reload} />
      </Row>
      {(d.phase === 'signed_out' || d.phase === 'code_sent') && (
        <Row label="Anmelden">
          <SignIn st={d} onChange={reload} />
        </Row>
      )}
      {d.phase === 'needs_setup' && (
        <Row label="Schlüssel" hint="Einmal einrichten, dann läuft alles von selbst.">
          <KeySetup onChange={reload} />
        </Row>
      )}
      {d.phase === 'needs_key' && (
        <Row label="Schlüssel">
          <NeedsKey onChange={reload} />
        </Row>
      )}
      {d.phase === 'ready' && <Ready st={d} onChange={reload} />}
    </div>
  )
}
