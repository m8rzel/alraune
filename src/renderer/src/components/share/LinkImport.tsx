// „Aus Link übernehmen“ (Seite „Mit mir geteilt“): Lese-Link einfügen → eigenes, unabhängiges Projekt auf diesem Gerät.
// Geht ohne Konto und ohne Speicherort; bei Passwort-Links fragt das Feld danach (Hauptprozess: sync/link-import.ts).
import { useEffect, useRef, useState } from 'react'
import { Download, Link2, X } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import { cx } from '../../lib/format'
import { clearIncomingLink, useIncomingLink } from '../../lib/incoming-link'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Button, IconButton, Spinner, inputCls } from '../ui'
import { useShareAct } from './shareApi'

export function LinkImport() {
  const s = useStore()
  const call = useShareAct()
  const [url, setUrl] = useState('')
  const [password, setPassword] = useState('')
  const [needsPassword, setNeedsPassword] = useState(false)
  const [wrong, setWrong] = useState(false)
  const [busy, setBusy] = useState(false)
  // Über alraune://link/… angekommen: nur vorausfüllen und hervorheben, nie selbst übernehmen
  const incoming = useIncomingLink()
  const formRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!incoming) return
    setUrl(incoming.url)
    setPassword('')
    setNeedsPassword(false)
    setWrong(false)
    formRef.current?.scrollIntoView({ block: 'center' })
    inputRef.current?.focus()
  }, [incoming])
  const fromApp = incoming !== null && incoming.url === url.trim()
  const submit = async (): Promise<void> => {
    if (!url.trim() || busy) return
    setBusy(true)
    const r = await call('share.linkImport', url.trim(), needsPassword ? password : null)
    setBusy(false)
    if (!r) return
    if (r.status === 'password') {
      setNeedsPassword(true)
      setWrong(r.wrong)
      return
    }
    clearIncomingLink()
    toast.success(`Als eigenes Projekt „${r.title}“ übernommen${r.threads === 0 ? '' : r.threads === 1 ? ' – mit einem Thread' : ` – mit ${r.threads} Threads`}. Es hängt nicht am Original.`)
    setUrl('')
    setPassword('')
    setNeedsPassword(false)
    setWrong(false)
    s.openProject(r.projectId)
  }
  return (
    <form
      ref={formRef}
      className={cx('@container flex flex-col gap-2 rounded-xl border p-3.5', fromApp ? 'border-ink' : 'border-line2')}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <h2 className="m-0 text-[13px] font-medium text-muted">Aus Link übernehmen</h2>
      <span className="text-[12.5px] leading-relaxed text-muted">
        Hat dir jemand einen Link geschickt, kannst du ihn als eigenes Projekt in {PRODUCT_NAME} übernehmen. Das ist eine Kopie: Sie hängt nicht am Original, und du brauchst
        dafür kein Konto.
      </span>
      {fromApp && (
        <div role="status" className="flex items-start gap-2 rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          <Link2 size={14} className="mt-0.5 flex-none" />
          <span className="min-w-0 flex-1">
            Diese Adresse kam über „In {PRODUCT_NAME} öffnen“ aus dem Browser (Server <span className="font-mono">{hostOf(url)}</span>). Prüfe sie und klick auf „Übernehmen“ –
            vorher wird nichts geladen oder angelegt.
          </span>
          <IconButton
            label="Verwerfen"
            onClick={() => {
              clearIncomingLink()
              setUrl('')
            }}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}
      <div className="flex flex-col gap-2 @[520px]:flex-row @[520px]:items-center">
        <input
          ref={inputRef}
          className={cx(inputCls, 'h-8 min-w-0 flex-1 font-mono text-[12px]')}
          placeholder="https://…/l/…#…"
          aria-label="Adresse des Links"
          spellCheck={false}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            setNeedsPassword(false)
            setWrong(false)
          }}
        />
        {!needsPassword && (
          <Button type="submit" disabled={busy || !url.trim()} className="self-start @[520px]:self-auto">
            {busy ? <Spinner /> : <Download size={14} />} Übernehmen
          </Button>
        )}
      </div>
      {needsPassword && (
        <div className="flex flex-col gap-1">
          <div className="flex flex-col gap-2 @[520px]:flex-row @[520px]:items-center">
            <input
              type="password"
              autoFocus
              autoComplete="off"
              className={cx(inputCls, 'h-8 @[520px]:max-w-[320px]')}
              placeholder="Passwort des Links"
              aria-label="Passwort des Links"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button type="submit" disabled={busy || !password} className="self-start @[520px]:self-auto">
              {busy ? <Spinner /> : <Download size={14} />} Entsperren und übernehmen
            </Button>
          </div>
          <span className={cx('text-[12px]', wrong ? 'text-danger' : 'text-muted')}>
            {wrong ? 'Das Passwort ist falsch.' : 'Dieser Link ist mit einem Passwort geschützt. Du bekommst es getrennt von der Adresse.'}
          </span>
        </div>
      )}
    </form>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return '?'
  }
}
