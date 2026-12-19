// Einstellungen → Speicherort & Schlüssel: wo Geteiltes liegt (Nur lokal / Nur Speicher / Eigener Server / gehostete Cloud),
// Anmeldung, Personen-Schlüssel (Wiederherstellung, Kopplung), Geräte und welche Projekte abgeglichen werden.
// „Nur lokal“ ist der Standard: dann gibt es hier nichts weiter zu tun und keine Verbindung.
import { useEffect, useState, type ReactNode } from 'react'
import { Cloud, Copy, ExternalLink, FileDown, FolderSync, HardDrive, KeyRound, Laptop, Link2, RefreshCw, Server, Trash2 } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import type { StorageMode, SyncStatus } from '@shared/api/sync'
import { act, friendlyError, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { confirmDialog } from '../controls'
import { Button, ProjectIcon, Spinner, Switch, inputCls } from '../ui'
import { WordCheck, WordGrid, WordsInput, cleanWords, wordsReady } from './RecoveryWords'
import { SyncProgressLine } from './SyncProgress'
import { TransfersOverview } from './Transfers'
import { MigrationNotice, StoreAccount, StoreTargetForm } from './StorageSettings'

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
  { id: 'storage', label: 'Nur Speicher', hint: 'Eigene Geräte über einen Ordner (iCloud, Dropbox) oder S3. Ohne Server, kostenlos.', icon: <FolderSync size={16} /> },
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
      const where = st.storage.mode === 'storage' ? 'Speicher' : 'Server'
      const ok = await confirmDialog(`Dieses Gerät trennt sich vom ${where}. Alle Projekte, Chats und Dateien auf diesem Gerät bleiben vollständig erhalten. Im ${where} und auf deinen anderen Geräten ändert sich nichts.`, {
        title: 'Zurück zu „Nur lokal“?',
        confirmLabel: 'Trennen'
      })
      if (!ok) return setPick(st.storage.mode)
    }
    setBusy(true)
    const r = await act('sync.setStorage', { mode, url: mode === 'server' ? url : null })
    setBusy(false)
    if (r) onChange()
    // Eigener Server: Auswahl und Adresse stehen lassen, damit man sie nach der Meldung korrigieren kann
    else if (mode !== 'server') setPick(st.storage.mode)
  }

  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="Speicherort für Geteiltes" className="grid grid-cols-1 gap-2 @[560px]:grid-cols-2 @[860px]:grid-cols-4">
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
                if (m.id !== 'server' && m.id !== 'storage' && m.id !== st.storage.mode) void apply(m.id)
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
      {pick === 'storage' && (st.storage.mode !== 'storage' || st.phase === 'signed_out') && <StoreTargetForm st={st} onChange={onChange} />}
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
            <input className={inputCls} aria-label="Adresse des Servers" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://sync.example.com" autoFocus={st.storage.mode !== 'server'} spellCheck={false} />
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
  const [company, setCompany] = useState(false)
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
      {/* Läuft die Anmeldung mit dem Firmenkonto, tritt das E-Mail-Feld zurück (sonst zwei Wege gleichzeitig offen) */}
      {!company && (
        <>
          <span className="text-[13.5px] text-text2">Melde dich mit deiner E-Mail-Adresse an. Ein Passwort gibt es nicht.</span>
          <div className="flex gap-2">
            <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
            <Button type="submit" variant="primary" disabled={busy || !email.includes('@')}>
              Code schicken
            </Button>
          </div>
        </>
      )}
      <CompanySignIn onChange={onChange} onActive={setCompany} />
    </form>
  )
}

/** „Mit Firmenkonto anmelden“ (OpenID Connect) – nur, wenn der eigene Server das anbietet */
function CompanySignIn({ onChange, onActive }: { onChange: () => void; onActive: (active: boolean) => void }) {
  const [offered, setOffered] = useState(false)
  const [userCode, setUserCode] = useState<string | null>(null)
  useEffect(() => onActive(userCode !== null), [userCode, onActive])
  useEffect(() => {
    let live = true
    invoke('sync.authMethods')
      .then((m) => live && setOffered(m.includes('oidc')))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!userCode) return
    let stop = false
    const tick = async (): Promise<void> => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 2000))
        if (stop) return
        try {
          if ((await invoke('sync.oidcPoll')).done) {
            setUserCode(null)
            onChange()
            return
          }
        } catch (x) {
          toast.error(x instanceof Error ? x.message : String(x))
          setUserCode(null)
          return
        }
      }
    }
    void tick()
    return () => {
      stop = true
    }
  }, [userCode, onChange])
  if (!offered) return null
  if (userCode)
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-line2 p-3">
        <span className="text-[13.5px]">Im Browser hat sich die Anmeldeseite deiner Firma geöffnet. Melde dich dort an und tippe danach diesen Code ein:</span>
        <span className="select-all font-mono text-lg tracking-widest">{userCode}</span>
        <span className="text-[12.5px] leading-snug text-muted">Gib den Code nur auf der Seite ein, die diese App gerade geöffnet hat – nie auf Bitten einer anderen Person.</span>
        <div className="flex items-center gap-2 text-xs text-muted">
          <Spinner /> Wartet auf die Anmeldung …
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              void invoke('sync.oidcCancel').catch(() => undefined)
              setUserCode(null)
            }}
          >
            Abbrechen
          </Button>
        </div>
      </div>
    )
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted">oder</span>
      <Button
        type="button"
        variant="secondary"
        onClick={() =>
          void invoke('sync.oidcStart')
            .then((r) => setUserCode(r.userCode))
            .catch((x) => toast.error(x instanceof Error ? x.message : String(x)))
        }
      >
        Mit Firmenkonto anmelden
      </Button>
    </div>
  )
}

function KeySetup({ onChange }: { onChange: () => void }) {
  const [words, setWords] = useState<string[] | null>(null)
  const [checking, setChecking] = useState(false)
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
      <WordCheck
        onBack={() => setChecking(false)}
        onConfirm={async (check) => {
          const r = await act('sync.confirmKey', check)
          if (r) {
            toast.success('Schlüssel eingerichtet')
            onChange()
          }
          return !!r
        }}
      />
    )

  return (
    <div className="flex flex-col gap-3">
      <WordGrid words={words} />
      <p className="rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
        Ohne diese Wörter und ohne ein eingerichtetes Gerät sind deine Daten am Speicherort verloren – niemand kann sie wiederherstellen. Dein Gerät speichert die Wörter nicht.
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
        toast.error(e instanceof Error ? friendlyError(e) : 'Kopplung fehlgeschlagen')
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
              <span>Beide Geräte zeigen jetzt einen Code. Stimmt er mit dem anderen Gerät überein?</span>
              <strong className="font-mono text-[15px] tracking-wider">{pairCode}</strong>
              {pairConfirmed ? (
                <span className="flex items-center gap-2 text-muted">
                  <Spinner /> Wartet auf die Freigabe am anderen Gerät …
                </span>
              ) : (
                <div className="flex flex-wrap gap-2">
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
            <span className="flex flex-col items-start gap-1">
              <span className="flex items-center gap-2 text-muted">
                <Spinner /> Wartet, bis das andere Gerät den Text hat …
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void invoke('sync.pairCancel').catch(() => undefined)
                  setPair(null)
                  setMode(null)
                }}
              >
                Abbrechen
              </Button>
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
          const r = await act('sync.restore', cleanWords(words))
          setBusy(false)
          if (r) {
            setWords('')
            toast.success('Schlüssel wiederhergestellt')
            onChange()
          }
        }}
      >
        <span className="text-[13.5px] leading-relaxed text-text2">
          Gib die 24 Wörter aus deinem Wiederherstellungs-Kit ein. Daraus entsteht hier derselbe Schlüssel wie auf deinem alten Gerät – dein Konto und alles Geteilte bleiben erhalten.
        </span>
        <WordsInput value={words} onChange={setWords} autoFocus />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy || !wordsReady(words)}>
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
          <KeyRound size={14} /> Ich habe kein altes Gerät mehr
        </Button>
      </div>
    </div>
  )
}

function AddDevice({ onApproved }: { onApproved: () => void }) {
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
        toast.error(e instanceof Error ? friendlyError(e) : 'Kopplung fehlgeschlagen')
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
                onApproved()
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
      <input className={cx(inputCls, 'font-mono text-[12px]')} value={text} onChange={(e) => setText(e.target.value)} placeholder="Kopplungs-Text einfügen" aria-label="Kopplungs-Text vom neuen Gerät" spellCheck={false} />
      <Button type="submit" disabled={!text.trim() || busy}>
        <Link2 size={13} /> Gerät hinzufügen
      </Button>
    </form>
  )
}

function Devices({ storage = false, locked = false }: { storage?: boolean; locked?: boolean }) {
  const devs = useApi('sync.devices', [], (e) => e.type === 'sync.updated')
  // Nach einer Freigabe meldet sich das neue Gerät erst, wenn es seinen Schlüssel geholt hat: bis dahin nachfragen
  const [awaitNew, setAwaitNew] = useState<number | null>(null)
  const count = devs.data?.length ?? 0
  useEffect(() => {
    if (awaitNew === null) return
    if (count > awaitNew) return setAwaitNew(null)
    let tries = 0
    const t = setInterval(() => {
      if (++tries > 15) {
        clearInterval(t)
        setAwaitNew(null)
      } else devs.reload()
    }, 2000)
    return () => clearInterval(t)
    // devs.reload ist stabil genug; neu starten nur bei neuem Stand
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitNew, count])
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col">
        {devs.error && (
          <span className="text-[13px] text-muted">{locked ? 'Gesperrt, solange das Konto zum Löschen vorgemerkt ist.' : 'Geräte konnten nicht geladen werden.'}</span>
        )}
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
                  const ok = await confirmDialog(
                    storage
                      ? `Die Daten von „${d.name}“ im Speicher werden gelöscht. Was auf dem Gerät liegt, bleibt dort. Ohne Server kann ein Gerät, das noch läuft, nicht ausgesperrt werden – es trägt sich beim nächsten Abgleich wieder ein.`
                      : `„${d.name}“ verliert den Zugang zum Server. Was auf dem Gerät liegt, bleibt dort.`,
                    { title: 'Gerät entfernen?', confirmLabel: 'Entfernen', danger: true }
                  )
                  if (ok && (await act('sync.removeDevice', d.id))) devs.reload()
                }}
              >
                <Trash2 size={13} /> Entfernen
              </Button>
            )}
          </div>
        ))}
      </div>
      <AddDevice onApproved={() => setAwaitNew(devs.data?.length ?? 0)} />
    </div>
  )
}

/** Alraune Cloud: Stufe des Kontos und der Weg zu den Konto-Seiten (Abo, Rechnungen, Export, Löschen) im Browser */
function CloudAccount({ locked = false }: { locked?: boolean }) {
  const billing = useApi('billing.get', [], (e) => e.type === 'share.updated')
  const [busy, setBusy] = useState(false)
  const b = billing.data
  const plan = b?.plans.find((p) => p.tier === b.tier)
  const open = async (section: string) => {
    setBusy(true)
    const r = await act('billing.account', section)
    setBusy(false)
    if (r) toast.info('Die Konto-Seite öffnet sich im Browser')
  }
  return (
    <span className="flex flex-col gap-1.5">
      <span className="text-[13px] text-text2">
        {/* Zum Löschen vorgemerkt: der Server sperrt das Abo – dann nur „Konto verwalten“ (dort: Zurücknehmen) */}
        {b ? <>Stufe <span className="font-medium text-ink">{plan?.name ?? b.tier}</span></> : billing.error ? (locked ? 'Abo gesperrt, solange das Konto zum Löschen vorgemerkt ist' : 'Stufe nicht abrufbar') : 'Stufe wird geladen …'}
      </span>
      <span className="flex flex-wrap gap-2">
        {b && b.tier === 'free' && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void open('abo')}>
            Upgrade
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={() => void open('abo')}>
          <ExternalLink size={13} /> Konto verwalten
        </Button>
      </span>
    </span>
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
      {st.storage.mode === 'storage' ? (
        <Row label="Speicher" hint="Ohne Server: nur deine eigenen Geräte – kein Teilen mit anderen, keine Links, keine Organisationen.">
          <StoreAccount st={st} onChange={onChange} />
        </Row>
      ) : (
      <Row label="Konto" hint="Beim Teilen vergleichst du mit der anderen Person einen Sicherheitscode – den zeigt der Teilen-Dialog.">
        <div className="flex flex-col gap-1 text-[14px]">
          <span>{st.email}</span>
          {st.deletionPending && st.error && (
            // Konto beim Server zum Löschen vorgemerkt: volle Meldung (Datum, Weg zum Zurücknehmen) statt abgeschnitten
            <span role="alert" className="mt-1 rounded-md bg-warn-bg px-2.5 py-2 text-[13px] text-warn">
              {st.error}
            </span>
          )}
          {st.storage.mode === 'cloud' && <CloudAccount locked={st.deletionPending} />}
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
      )}
      <Row label="Geräte">
        <Devices storage={st.storage.mode === 'storage'} locked={st.deletionPending} />
      </Row>
      <Row label="Abgleich" hint="Projekte, die du hier einschaltest, erscheinen auf deinen anderen Geräten – verschlüsselt.">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[13px] text-text2">
            <span className={cx('h-2 w-2 rounded-full', st.error ? 'bg-warn' : st.online ? 'bg-ok' : 'bg-line3')} />
            {/* Meldungen ganz zeigen (umbrechen), nur die kurze Zeitangabe wird gekürzt */}
            <span className={cx('min-w-0 flex-1', !st.error && 'truncate')}>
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
          <SyncProgressLine />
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
          <span className="text-[12px] text-muted">Mit geht: Projekt, Chats und Nachrichten. Nie dabei: Dateien aus deinen Ordnern, Logins und Schlüssel. Teilst du ein Projekt mit anderen, fallen dort auch lokale Pfade und Befehlszeilen weg.</span>
        </div>
      </Row>
      <Row label="Übertragungen" hint="Angehängte Dateien abgeglichener und geteilter Projekte – verschlüsselt und in Teilen, ohne feste Größengrenze. Beim gehosteten Dienst gilt die Grenze deines Abos.">
        <TransfersOverview />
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
      {d.migration && (
        <Row label="Umzug">
          <MigrationNotice st={d} onChange={reload} />
        </Row>
      )}
      {(d.phase === 'signed_out' || d.phase === 'code_sent') && d.storage.mode !== 'storage' && (
        <Row label="Anmelden">
          <SignIn st={d} onChange={reload} />
        </Row>
      )}
      {d.phase === 'needs_setup' && (
        <Row label="Schlüssel" hint={d.email ? `Angemeldet als ${d.email}. Einmal einrichten, dann läuft alles von selbst.` : 'Einmal einrichten, dann läuft alles von selbst.'}>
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
