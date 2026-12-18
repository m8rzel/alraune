import { useEffect, useState } from 'react'
import { Check, Copy, KeyRound, Terminal } from 'lucide-react'
import type { HarnessLoginHint } from '@shared/api/harness-login'
import type { HarnessId } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { invoke, useApi } from '../lib/api'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { HarnessTile, Spinner } from './ui'
import { PRODUCT_NAME } from '@shared/brand'

/** Wie oft geprüft wird, solange eine Login-Karte sichtbar ist. */
const RECHECK_MS = 5000

/** Login-Hinweise aller nicht angemeldeten Harnesses; lädt bei harness.updated neu. */
export function useLoginHints() {
  return useApi('harness.loginHints', [], (e) => e.type === 'harness.updated')
}

/**
 * Solange Karten sichtbar sind: alle paar Sekunden und beim Fensterfokus nur diese Harnesses neu prüfen.
 * Der Hauptprozess meldet harness.updated bei Änderung, damit laden die Listen neu.
 */
export function useLoginRecheck(ids: HarnessId[]): void {
  const key = [...ids].sort().join(',')
  useEffect(() => {
    if (!key) return
    const list = key.split(',') as HarnessId[]
    let busy = false
    const tick = async () => {
      if (busy) return
      busy = true
      try {
        const r = await invoke('harness.recheck', list)
        for (const id of r.loggedIn) toast.success(`${HARNESS_LABELS[id]} ist jetzt angemeldet`)
      } catch {
        /* Dienst noch nicht da – nächster Versuch */
      } finally {
        busy = false
      }
    }
    const t = setInterval(() => void tick(), RECHECK_MS)
    const onFocus = () => void tick()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', onFocus)
    }
  }, [key])
}

/** Befehl mit Kopier-Knopf. */
export function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Kopieren ging nicht – bitte von Hand markieren.')
    }
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border border-[#E3E1DB] bg-[#FCFBF9] py-1 pr-1 pl-2.5">
      <Terminal size={13} className="flex-none text-muted" />
      <code className="selectable min-w-0 flex-1 truncate font-mono text-[12.5px]">{command}</code>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label="Befehl kopieren"
        className="flex h-[26px] flex-none items-center gap-1 rounded-md border border-[#E3E1DB] bg-white px-2 text-xs font-medium text-[#4A4945] transition-colors hover:bg-hover"
      >
        {copied ? <Check size={12} className="text-[#2E7D57]" /> : <Copy size={12} />}
        {copied ? 'Kopiert' : 'Kopieren'}
      </button>
    </div>
  )
}

/**
 * Karte „Nicht angemeldet“: genauer Befehl für das eigene Terminal, Kopier-Knopf, Hinweis auf automatische Erkennung.
 * Leitstand meldet nie selbst an.
 */
export function HarnessLoginCard({ hint, compact = false, className }: { hint: HarnessLoginHint; compact?: boolean; className?: string }) {
  return (
    <div
      data-testid={`login-card-${hint.harness}`}
      className={cx('flex flex-col gap-2 rounded-xl border px-3 py-2.5', hint.optional ? 'border-line bg-white' : 'border-[#E6D3A8] bg-[#FFFBF0]', className)}
    >
      <div className="flex items-center gap-2 text-[13px]">
        {compact ? <KeyRound size={14} className="flex-none text-[#7A5B12]" /> : <HarnessTile harness={hint.harness} size={22} />}
        <b className="font-medium">
          {hint.label} {hint.optional ? 'hat noch keine Zugänge' : 'ist nicht angemeldet'}
        </b>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-muted">
          <Spinner size={11} /> prüft automatisch
        </span>
      </div>
      <span className="text-xs leading-normal text-[#4A4945]">
        Führe diesen Befehl in deinem eigenen Terminal aus. {hint.after}
        {hint.optional ? ' Lokale Modelle über Ollama gehen auch ohne.' : ''}
      </span>
      <CommandLine command={hint.command} />
      {!compact && <span className="text-xs text-muted">{PRODUCT_NAME} meldet dich nie selbst an. Sobald der Login fertig ist, erkennt die App das von allein.</span>}
    </div>
  )
}

/** Alle Login-Karten (z. B. auf der Harness-Seite), mit Neuprüfen solange sichtbar. */
export function HarnessLoginCards({ only, includeOptional = true }: { only?: HarnessId[]; includeOptional?: boolean }) {
  const hints = useLoginHints()
  const list = (hints.data ?? []).filter((h) => (!only || only.includes(h.harness)) && (includeOptional || !h.optional))
  useLoginRecheck(list.map((h) => h.harness))
  if (!list.length) return null
  return (
    <div className="flex flex-col gap-2">
      {list.map((h) => (
        <HarnessLoginCard key={h.harness} hint={h} />
      ))}
    </div>
  )
}
