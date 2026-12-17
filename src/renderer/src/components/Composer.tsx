// Eingabefeld nach claude.ai: Textfeld oben, darunter links „+“ (Dateien, Bilder, Kontext), rechts die Fußzeile
// (Harness/Modell/Aufwand, Nutzungsring), Diktieren und Senden bzw. Stopp. Enter sendet, Shift+Enter bricht um.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, BookText, FileText, Image as ImageIcon, Mic, Paperclip, Plus, X } from 'lucide-react'
import type { DictationAvailability, DictationEvent } from '@shared/api/dictation'
import { friendlyError, invoke, onUiEvent } from '../lib/api'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { MenuButton, type MenuEntry } from './Menu'

interface Attachment {
  id: string
  kind: 'file' | 'image' | 'doc'
  label: string
  /** Pfad bei Dateien/Bildern. */
  path?: string
  /** Inhalt bei Kontext-Dokumenten. */
  content?: string
}

interface Props {
  placeholder: string
  onSend: (text: string) => Promise<unknown> | unknown
  busy?: boolean
  onStop?: () => void
  disabled?: boolean
  size?: 'lg' | 'md' | 'sm'
  /** Rechts in der Fußzeile, vor Diktieren/Senden (Harness-Popover, Nutzungsring). */
  footer?: ReactNode
  autoFocus?: boolean
  initial?: string
  /** Projekt für „Kontext“ im Plus-Menü. */
  projectId?: string | null
}

const CONTEXT_LIMIT = 12_000

/** Hängt Anhänge als Text an: Pfade für Dateien/Bilder (die Harness liest sie selbst), Inhalt für Kontext-Docs. */
function withAttachments(text: string, list: Attachment[]): string {
  if (!list.length) return text
  const files = list.filter((a) => a.kind !== 'doc')
  const docs = list.filter((a) => a.kind === 'doc')
  let out = text
  if (files.length) out += '\n\nAnhänge (lokale Pfade):\n' + files.map((a) => `- ${a.path}${a.kind === 'image' ? ' (Bild)' : ''}`).join('\n')
  for (const d of docs) {
    const body = (d.content ?? '').length > CONTEXT_LIMIT ? d.content!.slice(0, CONTEXT_LIMIT) + '\n…(gekürzt)' : (d.content ?? '')
    out += `\n\n---\nKontext aus „${d.label}“:\n\n${body}`
  }
  return out
}

type Recognition = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  stop: () => void
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
type RecognitionCtor = new () => Recognition

function recognitionCtor(): RecognitionCtor | null {
  // Electron liefert die Web-Speech-Klasse mit, aber ohne Erkennungsdienst dahinter: der Start blockiert dann den
  // Audio-Thread, statt einen Fehler zu melden (im gepackten Build beobachtet). Dort gilt das Diktat als nicht verfügbar.
  if (/\bElectron\//.test(navigator.userAgent)) return null
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Einmal pro Sitzung gemerkt: Web Speech hat hier nicht funktioniert (Electron ohne Google-Dienst). */
let dictationBroken = false
const DICTATION_HINT = 'Spracherkennung im Browser ist hier nicht verfügbar. Nutze das macOS-Diktat: Feld anklicken und zweimal Fn (bzw. 🌐) drücken.'

/** Einmal gefragt: gibt es den nativen macOS-Helfer? */
let nativeAvailability: Promise<DictationAvailability> | null = null
function loadNativeAvailability(): Promise<DictationAvailability> {
  nativeAvailability ??= invoke('dictation.available').catch(() => ({ available: false }) as DictationAvailability)
  return nativeAvailability
}

/**
 * Diktat: bevorzugt der native macOS-Helfer (Spracherkennung auf dem Gerät), Zwischenstand als Live-Text,
 * das Endergebnis wird übernommen. Web Speech nur als Rückfall, wenn der Helfer fehlt (z. B. außerhalb von macOS).
 */
function useDictation(onText: (t: string) => void) {
  const [native, setNative] = useState<DictationAvailability | null>(null)
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [webBroken, setWebBroken] = useState(dictationBroken || !recognitionCtor())
  const rec = useRef<Recognition | null>(null)
  const session = useRef<string | null>(null)
  /** Ereignisse, die vor der Antwort von dictation.start ankommen. */
  const early = useRef<{ sessionId: string; event: DictationEvent }[] | null>(null)
  /** Stopp geklickt, solange dictation.start noch nicht geantwortet hatte. */
  const stopEarly = useRef(false)
  const onTextRef = useRef(onText)
  onTextRef.current = onText

  useEffect(() => {
    let alive = true
    void loadNativeAvailability().then((a) => alive && setNative(a))
    return () => {
      alive = false
    }
  }, [])

  /** Ein Ereignis der eigenen Sitzung verarbeiten (nur Refs und Setter, daher stabil). */
  const applyEvent = (ev: DictationEvent): void => {
    if (ev.kind === 'partial') setInterim(ev.text)
    else if (ev.kind === 'final') {
      setInterim('')
      if (ev.text.trim()) onTextRef.current(ev.text)
    } else if (ev.kind === 'error') toast.error(ev.message)
    else if (ev.kind === 'end') {
      session.current = null
      setListening(false)
      setInterim('')
    }
  }

  useEffect(() => {
    const off = onUiEvent((e) => {
      if (e.type !== 'dictation.event') return
      if (e.sessionId === session.current) applyEvent(e.event)
      else if (!session.current && early.current) early.current.push({ sessionId: e.sessionId, event: e.event })
    })
    return () => {
      off()
      if (session.current) void invoke('dictation.stop', session.current).catch(() => undefined)
      rec.current?.stop()
    }
  }, [])

  const useNative = !!native?.available
  const broken = !useNative && webBroken

  const startNative = async (): Promise<void> => {
    early.current = []
    stopEarly.current = false
    setListening(true)
    try {
      const { sessionId } = await invoke('dictation.start')
      session.current = sessionId
      // „Stopp“ kam, bevor der Helfer lief: jetzt nachholen
      if (stopEarly.current) void invoke('dictation.stop', sessionId).catch(() => undefined)
      const queued = early.current ?? []
      early.current = null
      for (const q of queued) if (q.sessionId === sessionId) applyEvent(q.event)
    } catch (err) {
      early.current = null
      setListening(false)
      toast.error(friendlyError(err))
    }
  }

  const startWeb = (): void => {
    const Ctor = recognitionCtor()
    if (!Ctor || webBroken) return
    const r = new Ctor()
    r.lang = 'de-DE'
    r.interimResults = false
    r.continuous = true
    r.onresult = (e) => {
      let t = ''
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) t += e.results[i][0].transcript
      if (t) onTextRef.current(t)
    }
    r.onerror = (e) => {
      if (['network', 'not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) {
        dictationBroken = true
        setWebBroken(true)
        toast.info(DICTATION_HINT)
      }
    }
    r.onend = () => setListening(false)
    try {
      r.start()
      rec.current = r
      setListening(true)
    } catch {
      dictationBroken = true
      setWebBroken(true)
    }
  }

  const start = (): void => {
    if (listening) return
    if (useNative) void startNative()
    else startWeb()
  }
  const stop = (): void => {
    if (useNative) {
      // Aufnahme endet sofort, das Endergebnis kommt noch über 'final'
      if (session.current) void invoke('dictation.stop', session.current).catch((err) => toast.error(friendlyError(err)))
      else stopEarly.current = true
      return
    }
    rec.current?.stop()
    setListening(false)
  }
  const hint = broken ? (native?.reason ?? DICTATION_HINT) : null
  return { listening, broken, hint, interim, start, stop }
}

export function Composer({ placeholder, onSend, busy, onStop, disabled, size = 'md', footer, autoFocus, initial, projectId }: Props) {
  const [text, setText] = useState(initial ?? '')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const ref = useRef<HTMLTextAreaElement>(null)
  const dictation = useDictation((t) => setText((prev) => (prev ? prev.replace(/\s*$/, ' ') : '') + t.trim()))

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(size === 'lg' ? 260 : 220, el.scrollHeight) + 'px'
  }, [text, size])
  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])
  useEffect(() => {
    if (initial !== undefined) setText(initial)
  }, [initial])

  const send = async () => {
    const t = text.trim()
    if ((!t && !attachments.length) || disabled) return
    const full = withAttachments(t || 'Siehe Anhänge.', attachments)
    const keep = attachments
    setText('')
    setAttachments([])
    const res = await onSend(full)
    if (res === false) {
      setText(t)
      setAttachments(keep)
    }
  }

  const addFiles = async (kind: 'files' | 'images') => {
    const paths = await invoke('ui.pickFiles', kind).catch(() => [] as string[])
    if (!paths.length) return
    setAttachments((a) => [...a, ...paths.map<Attachment>((p) => ({ id: p, kind: kind === 'images' ? 'image' : 'file', label: p.split('/').pop() ?? p, path: p }))])
    ref.current?.focus()
  }

  const plusItems = (): MenuEntry[] => [
    { label: 'Dateien hinzufügen', icon: <Paperclip size={15} />, onSelect: () => void addFiles('files') },
    { label: 'Bilder hinzufügen', icon: <ImageIcon size={15} />, onSelect: () => void addFiles('images') },
    projectId
      ? { label: 'Kontext aus dem Projekt', icon: <BookText size={15} />, submenu: [{ kind: 'custom', id: 'ctx', render: (close) => <ContextPicker projectId={projectId} onPick={(a) => (setAttachments((l) => [...l, a]), close())} /> }] }
      : { label: 'Kontext aus dem Projekt', icon: <BookText size={15} />, disabled: 'Nur in einem Projekt' }
  ]

  const showStop = busy && onStop && !text.trim()
  const canSend = (!!text.trim() || attachments.length > 0) && !disabled
  const lg = size === 'lg'
  const sm = size === 'sm'

  return (
    <div
      className={cx(
        'flex flex-col border border-line2 bg-surface transition-shadow focus-within:border-line3',
        lg ? 'gap-3 rounded-[20px] px-4 pt-4 pb-3 shadow-[0_4px_20px_rgba(0,0,0,0.05)]' : sm ? 'gap-2 rounded-[16px] px-3 pt-2.5 pb-2' : 'gap-2.5 rounded-[18px] px-3.5 pt-3 pb-2.5 shadow-[0_2px_10px_rgba(0,0,0,0.04)]',
        'focus-within:shadow-[0_4px_22px_rgba(0,0,0,0.08)]'
      )}
    >
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {attachments.map((a) => (
            <span key={a.id} className="flex max-w-[260px] items-center gap-1.5 rounded-lg border border-line bg-raised py-1 pr-1 pl-2 text-xs text-text2" title={a.path ?? a.label}>
              {a.kind === 'image' ? <ImageIcon size={13} /> : a.kind === 'doc' ? <BookText size={13} /> : <FileText size={13} />}
              <span className="truncate">{a.label}</span>
              <button aria-label={`${a.label} entfernen`} className="flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink" onClick={() => setAttachments((l) => l.filter((x) => x.id !== a.id))}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={disabled}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
        className={cx(
          'min-w-0 resize-none border-0 bg-transparent px-1 text-ink outline-none placeholder:text-faint disabled:cursor-not-allowed',
          lg ? 'min-h-[48px] text-[16px] leading-[1.5]' : sm ? 'text-[14px] leading-[1.45]' : 'min-h-[26px] text-[15px] leading-[1.5]'
        )}
      />
      {dictation.interim && (
        <div aria-live="polite" className="px-1 text-[13px] leading-[1.45] text-muted italic">
          {dictation.interim}
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <MenuButton
          label="Hinzufügen: Dateien, Bilder, Kontext"
          items={plusItems}
          placement="top-start"
          width={250}
          className={cx('flex flex-none items-center justify-center rounded-lg border border-line2 text-text2 hover:bg-hover hover:text-ink', sm ? 'h-7 w-7' : 'h-8 w-8')}
        >
          <Plus size={sm ? 16 : 17} strokeWidth={1.8} />
        </MenuButton>
        <div className="ml-auto flex min-w-0 items-center gap-1">
          {footer}
          <button
            aria-label={dictation.listening ? 'Diktat beenden' : 'Diktieren'}
            title={dictation.hint ?? (dictation.listening ? 'Diktat beenden' : 'Diktieren')}
            disabled={dictation.broken || disabled}
            onClick={() => (dictation.listening ? dictation.stop() : dictation.start())}
            className={cx(
              'flex flex-none items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
              sm ? 'h-7 w-7' : 'h-8 w-8',
              dictation.listening && 'bg-[rgba(201,106,74,0.14)] text-accent'
            )}
          >
            <Mic size={sm ? 15 : 16} />
          </button>
          <button
            aria-label={showStop ? 'Stoppen' : 'Senden'}
            title={showStop ? 'Stoppen' : 'Senden (Enter)'}
            disabled={!showStop && !canSend}
            onClick={() => (showStop ? onStop?.() : void send())}
            className={cx(
              'flex flex-none items-center justify-center transition-[opacity,background] disabled:opacity-35',
              showStop ? 'bg-ink text-surface hover:opacity-90' : 'bg-accent text-accent-fg hover:brightness-110',
              sm ? 'h-7 w-7 rounded-lg' : 'h-8 w-8 rounded-[10px]'
            )}
          >
            {showStop ? <span className="h-[9px] w-[9px] rounded-[2px] bg-current" /> : <ArrowUp size={sm ? 15 : 16} strokeWidth={2.4} />}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Liste der Projekt-Docs und Memory-Dokumente; Auswahl hängt den Inhalt als Kontext an. */
function ContextPicker({ projectId, onPick }: { projectId: string; onPick: (a: Attachment) => void }) {
  const [items, setItems] = useState<{ id: string; label: string; sub: string; load: () => Promise<string> }[] | null>(null)
  useEffect(() => {
    let alive = true
    Promise.all([invoke('hub.docs.list', projectId).catch(() => []), invoke('memory.list', projectId).catch(() => [])]).then(([docs, mem]) => {
      if (!alive) return
      setItems([
        ...docs.map((d) => ({ id: 'doc:' + d.id, label: d.title, sub: 'Doc', load: async () => d.content })),
        ...mem.filter((m) => m.content.trim()).map((m) => ({ id: 'mem:' + m.id, label: m.title, sub: 'Memory', load: async () => m.content }))
      ])
    })
    return () => {
      alive = false
    }
  }, [projectId])
  if (!items) return <div className="px-2.5 py-2 text-[13px] text-muted">Lade …</div>
  if (!items.length) return <div className="px-2.5 py-2 text-[13px] text-muted">Noch keine Docs oder Memory im Projekt.</div>
  return (
    <div className="flex max-h-[300px] flex-col overflow-y-auto">
      {items.map((it) => (
        <button
          key={it.id}
          className="flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[14px] hover:bg-hover"
          onClick={async () => onPick({ id: it.id, kind: 'doc', label: it.label, content: await it.load() })}
        >
          <BookText size={15} className="flex-none text-text2" />
          <span className="min-w-0 flex-1 truncate">{it.label}</span>
          <span className="text-xs text-muted">{it.sub}</span>
        </button>
      ))}
    </div>
  )
}
