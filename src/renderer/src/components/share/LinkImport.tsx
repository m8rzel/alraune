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
import { importedParts } from './shareModel'
import { t } from '@shared/i18n'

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
    toast.success(t('Imported as your own project “{title}”{parts}. It is not linked to the original.', { title: r.title, parts: importedParts(r) }))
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
      <h2 className="m-0 text-[13px] font-medium text-muted">{t('Import from link')}</h2>
      <span className="text-[12.5px] leading-relaxed text-muted">
        {t('If someone sent you a link, you can import it as your own project in {product}. It is a copy: it is not linked to the original, and you need no account for it.', { product: PRODUCT_NAME })}
      </span>
      {fromApp && (
        <div role="status" className="flex items-start gap-2 rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          <Link2 size={14} className="mt-0.5 flex-none" />
          <span className="min-w-0 flex-1">
            {t('This address came from the browser via “Open in {product}” (server {host}). Check it and click “Import” – nothing is loaded or created before that.', { product: PRODUCT_NAME, host: hostOf(url) })}
          </span>
          <IconButton
            label={t('Discard')}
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
          aria-label={t('Link address')}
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
            {busy ? <Spinner /> : <Download size={14} />} {t('Import')}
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
              placeholder={t('Link password')}
              aria-label={t('Link password')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button type="submit" disabled={busy || !password} className="self-start @[520px]:self-auto">
              {busy ? <Spinner /> : <Download size={14} />} {t('Unlock and import')}
            </Button>
          </div>
          <span className={cx('text-[12px]', wrong ? 'text-danger' : 'text-muted')}>
            {wrong ? t('The password is wrong.') : t('This link is protected with a password. You get it separately from the address.')}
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
