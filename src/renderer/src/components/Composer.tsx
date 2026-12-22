// Eingabefeld nach claude.ai: Textfeld oben, darunter links „+“ (Dateien, Bilder, Kontext), rechts die Fußzeile
// (Harness/Modell/Aufwand, Nutzungsring), Diktieren und Senden bzw. Stopp. Enter sendet, Shift+Enter bricht um.
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { ArrowUp, BookOpen, BookText, Image as ImageIcon, Mic, Paperclip, Plug, Plus, Puzzle, Sparkles } from 'lucide-react'
import type { DictationAvailability, DictationEvent } from '@shared/api/dictation'
import { IDLE, begin, cancel, commit, display, isActive, joinDictated, onPartial, onReady, pushLevel, requestStop, type DictationState } from '../lib/dictation'
import { ATTACHMENT_DATA_CHUNK, isImagePath, joinAttachments, type MessageAttachment } from '@shared/attachments'
import { joinTags, type MessageTag } from '@shared/tags'
import { act, friendlyError, invoke, onUiEvent, pathForFile } from '../lib/api'
import { chatKey, onChatContext, takeChatContext } from '../lib/chatContext'
import { useStore } from '../lib/store'
import type { ConnectorPick, PluginPickItem, SkillPickItem, ThreadConnector } from '@shared/api/hub'
import { AttachmentTile, ReplyTile } from './Attachments'
import { joinReplies, type SelectionAnswer } from '../lib/quote'
import { INBOX_PROJECT_ID } from '@shared/types'
import { cx, tokenText } from '../lib/format'
import { toast } from '../lib/toast'
import { MenuButton, type MenuEntry } from './Menu'
import { TypeSwatch } from './library/types'
import { DOC_TEMPLATES } from './docTemplates'
import { LevelMeter, type LevelSource } from './composer/LevelMeter'
import { connectorTag, createTag, pluginTag, skillTag, TAG_TILES, TagPill, tagLook } from './composer/Tags'

/** Anhang im Eingabefeld: Datei/Bild (schon in den Anhang-Ordner kopiert) oder Kontext-Dokument. */
type Attachment = MessageAttachment & { id: string; size?: number; pages?: number | null }

/** Zugriff von außen: Antworten auf markierte Stellen sammeln. */
export interface ComposerHandle {
  addReply: (answer: SelectionAnswer) => void
}

interface Props {
  handle?: RefObject<ComposerHandle | null>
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
  /** Zitat für „Antworten“: wird vor den schon getippten Text gesetzt, statt ihn zu ersetzen. */
  quote?: string
  /** Pillen beim Öffnen (z. B. „Design“ aus „Etwas Neues erstellen“). */
  initialTags?: MessageTag[]
  /** initialTags zu den vorhandenen Pillen hinzufügen (Startseite: Art wählen) statt die Liste zu ersetzen (Bearbeiten) */
  addInitialTags?: boolean
  /** Projekt für „Kontext“ im Plus-Menü. */
  projectId?: string | null
  /** Eingabefeld bekommt den Fokus (z. B. Harness vorwärmen). */
  onFocus?: () => void
  /** Wofür im Plus-Menü Connectors gewählt werden (Thread, neuer Chat, Koordinator); ohne: kein Eintrag. */
  connectorPick?: ConnectorPick | null
  /** Keine Anhänge (Inkognito-Chat: Anhänge würden sonst in den Datenordner kopiert) – kein Plus-Menü, kein Ablegen/Einfügen von Dateien. */
  noFiles?: boolean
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
const DICTATION_HINT = 'Speech recognition in the browser isn’t available here. Use macOS dictation: click the field and press Fn (or 🌐) twice.'

/** Einmal gefragt: gibt es den nativen macOS-Helfer? */
let nativeAvailability: Promise<DictationAvailability> | null = null
function loadNativeAvailability(): Promise<DictationAvailability> {
  nativeAvailability ??= invoke('dictation.available').catch(() => ({ available: false }) as DictationAvailability)
  return nativeAvailability
}

/** Wo das Diktat Text liest und hinschreibt (das Eingabefeld). */
interface DictationHost {
  get: () => { text: string; caret: number }
  set: (text: string, caret: number) => void
}

/**
 * Diktat: bevorzugt der native macOS-Helfer (Spracherkennung auf dem Gerät). Der erkannte Text steht live im Feld
 * (vorläufig, kursiv), dazu der echte Eingangspegel. Stopp übernimmt den Text, Escape verwirft nur den diktierten Teil.
 * Web Speech nur als Rückfall, wenn der Helfer fehlt (z. B. außerhalb von macOS).
 */
export function useDictation(host: DictationHost) {
  const [native, setNative] = useState<DictationAvailability | null>(null)
  const [state, setState] = useState<DictationState>(IDLE)
  const stateRef = useRef(state)
  const [webListening, setWebListening] = useState(false)
  const [webBroken, setWebBroken] = useState(dictationBroken || !recognitionCtor())
  const rec = useRef<Recognition | null>(null)
  const session = useRef<string | null>(null)
  /** Ereignisse, die vor der Antwort von dictation.start ankommen. */
  const early = useRef<{ sessionId: string; event: DictationEvent }[] | null>(null)
  /** Stopp geklickt, solange dictation.start noch nicht geantwortet hatte. */
  const stopEarly = useRef(false)
  /** Zählt Starts; Abbrechen, Senden oder Abbau erhöhen ihn, eine noch laufende Startanfrage verwirft dann ihre Sitzung. */
  const gen = useRef(0)
  // Pegel außerhalb des React-Zustands: nur die Pegelanzeige zeichnet bei jedem Wert neu, nicht das ganze Feld
  const levels = useRef<number[]>([])
  const levelSubs = useRef(new Set<() => void>())
  const levelSource = useRef<LevelSource>({
    get: () => levels.current,
    subscribe: (fn) => {
      levelSubs.current.add(fn)
      return () => {
        levelSubs.current.delete(fn)
      }
    }
  }).current
  const setLevels = (next: number[]): void => {
    levels.current = next
    levelSubs.current.forEach((fn) => fn())
  }
  const hostRef = useRef(host)
  hostRef.current = host

  const update = (next: DictationState): void => {
    stateRef.current = next
    setState(next)
  }
  /** Ergebnis ins Feld schreiben und den Zustand beenden. */
  const settle = (r: { state: DictationState; text: string; caret: number }): string => {
    update(r.state)
    hostRef.current.set(r.text, r.caret)
    return r.text
  }

  useEffect(() => {
    let alive = true
    void loadNativeAvailability().then((a) => alive && setNative(a))
    return () => {
      alive = false
    }
  }, [])

  /** Ein Ereignis der eigenen Sitzung verarbeiten (nur Refs und Setter, daher stabil). */
  const applyEvent = (ev: DictationEvent): void => {
    const s = stateRef.current
    if (ev.kind === 'ready') update(onReady(s))
    else if (ev.kind === 'partial') update(onPartial(s, ev.text))
    else if (ev.kind === 'level') {
      if (isActive(s)) setLevels(pushLevel(levels.current, ev.value))
    }
    else if (ev.kind === 'final') {
      if (isActive(s)) settle(commit(s, ev.text))
    } else if (ev.kind === 'error') {
      toast.error(ev.message)
      // Bis dahin Erkanntes bleibt stehen (wie beim Ende ohne Endergebnis)
      if (isActive(s)) settle(commit(s))
    } else if (ev.kind === 'end') {
      session.current = null
      // Ende ohne Endergebnis: der letzte Zwischenstand zählt
      if (isActive(stateRef.current)) settle(commit(stateRef.current))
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
      gen.current++
      if (session.current) void invoke('dictation.stop', session.current).catch(() => undefined)
      rec.current?.stop()
    }
  }, [])

  const useNative = !!native?.available
  const broken = !useNative && webBroken

  const startNative = async (): Promise<void> => {
    early.current = []
    stopEarly.current = false
    const mine = ++gen.current
    const { text, caret } = hostRef.current.get()
    setLevels([])
    update(begin(text, caret))
    try {
      const { sessionId } = await invoke('dictation.start')
      if (gen.current !== mine) {
        early.current = null
        void invoke('dictation.stop', sessionId).catch(() => undefined)
        return
      }
      session.current = sessionId
      // „Stopp“ kam, bevor der Helfer lief: jetzt nachholen
      if (stopEarly.current) void invoke('dictation.stop', sessionId).catch(() => undefined)
      const queued = early.current ?? []
      early.current = null
      for (const q of queued) if (q.sessionId === sessionId) applyEvent(q.event)
    } catch (err) {
      early.current = null
      if (gen.current === mine && isActive(stateRef.current)) settle(cancel(stateRef.current))
      toast.error(friendlyError(err))
    }
  }

  /** Laufende Sitzung beenden, ohne auf ihr Ergebnis zu warten (Escape, Senden). */
  const detach = (): void => {
    if (session.current) void invoke('dictation.stop', session.current).catch(() => undefined)
    gen.current++
    session.current = null
  }

  const startWeb = (): void => {
    const Ctor = recognitionCtor()
    if (!Ctor || webBroken) return
    const r = new Ctor()
    r.lang = 'de-DE'
    r.interimResults = false
    r.continuous = true
    r.onresult = (e) => {
      let fin = ''
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) fin += e.results[i][0].transcript
      if (!fin) return
      const cur = hostRef.current.get()
      const j = joinDictated(cur.text.slice(0, cur.caret), fin, cur.text.slice(cur.caret))
      hostRef.current.set(j.text, j.caret)
    }
    r.onerror = (e) => {
      if (['network', 'not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) {
        dictationBroken = true
        setWebBroken(true)
        toast.info(t(DICTATION_HINT))
      }
    }
    r.onend = () => setWebListening(false)
    try {
      r.start()
      rec.current = r
      setWebListening(true)
    } catch {
      dictationBroken = true
      setWebBroken(true)
    }
  }

  const active = isActive(state)
  const start = (): void => {
    if (active || webListening) return
    if (useNative) void startNative()
    else startWeb()
  }
  /** Stopp: Aufnahme endet, der Text bleibt bearbeitbar im Feld (das Endergebnis kommt noch über 'final'). */
  const stop = (): void => {
    if (useNative) {
      if (!active) return
      update(requestStop(stateRef.current))
      if (session.current) void invoke('dictation.stop', session.current).catch((err) => toast.error(friendlyError(err)))
      else stopEarly.current = true
      return
    }
    rec.current?.stop()
    setWebListening(false)
  }
  /** Escape: diktierten Teil verwerfen. */
  const discard = (): void => {
    if (!isActive(stateRef.current)) return
    detach()
    settle(cancel(stateRef.current))
  }
  /** Senden während der Aufnahme: aktuellen Stand übernehmen, Aufnahme beenden, ganzen Feldtext zurückgeben. */
  const takeNow = (): string => {
    // Endergebnis schon übernommen, nur noch nicht gezeichnet: Feldtext gilt, nichts leeren
    if (!isActive(stateRef.current)) return hostRef.current.get().text
    detach()
    return settle(commit(stateRef.current))
  }
  const hint = broken ? (native?.reason ?? t(DICTATION_HINT)) : null
  return { active, state, levels: levelSource, listening: active || webListening, broken, hint, start, stop, discard, takeNow }
}

export function Composer({ handle, placeholder, onSend, busy, onStop, disabled, size = 'md', footer, autoFocus, initial, quote, initialTags, addInitialTags, projectId, onFocus, connectorPick, noFiles }: Props) {
  const store = useStore()
  const [pickConnectors, setPickConnectors] = useState<ThreadConnector[] | null>(null)
  const [pickSkills, setPickSkills] = useState<SkillPickItem[] | null>(null)
  const [pickPlugins, setPickPlugins] = useState<PluginPickItem[] | null>(null)
  const pickKey = connectorPick ? JSON.stringify(connectorPick) : null
  const currentPick = useRef(pickKey)
  currentPick.current = pickKey
  const loadPickConnectors = () => {
    const key = pickKey
    if (!connectorPick || !key) return
    // Späte Antwort eines vorherigen Threads/Projekts verwerfen
    invoke('hub.connectors.forPick', connectorPick)
      .then((r) => currentPick.current === key && setPickConnectors(r))
      .catch(() => currentPick.current === key && setPickConnectors(null))
    invoke('hub.skills.forPick', connectorPick)
      .then((r) => currentPick.current === key && setPickSkills(r))
      .catch(() => currentPick.current === key && setPickSkills(null))
    invoke('hub.plugins.forPick', connectorPick)
      .then((r) => currentPick.current === key && setPickPlugins(r))
      .catch(() => currentPick.current === key && setPickPlugins(null))
  }
  // Beim Wechsel laden; beim Öffnen des Plus-Menüs zusätzlich (onOpenChange)
  useEffect(() => {
    setPickConnectors(null)
    setPickSkills(null)
    setPickPlugins(null)
    loadPickConnectors()
  }, [pickKey])
  const [text, setText] = useState(initial ?? '')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [tags, setTags] = useState<MessageTag[]>(initialTags ?? [])
  const [replies, setReplies] = useState<(SelectionAnswer & { id: number })[]>([])
  const replyId = useRef(0)
  useImperativeHandle(
    handle,
    () => ({
      addReply: (answer) => {
        setReplies((list) => [...list, { ...answer, id: ++replyId.current }])
        requestAnimationFrame(() => ref.current?.focus())
      }
    }),
    []
  )
  const ref = useRef<HTMLTextAreaElement>(null)
  const textRef = useRef(text)
  textRef.current = text
  const liveRef = useRef<HTMLDivElement>(null)
  /** Letzte Cursor-Stelle im Feld (null = noch nie hineingeklickt → Diktat ans Ende). */
  const caretRef = useRef<number | null>(null)
  /** Cursor, der nach dem Diktat gesetzt wird, sobald das Feld wieder da ist. */
  const pendingCaret = useRef<number | null>(null)
  const dictation = useDictation({
    get: () => {
      const el = ref.current
      const txt = textRef.current
      const caret = el && document.activeElement === el ? el.selectionStart : (caretRef.current ?? txt.length)
      return { text: txt, caret: Math.min(caret, txt.length) }
    },
    set: (txt, caret) => {
      textRef.current = txt
      pendingCaret.current = caret
      setText(txt)
    }
  })
  useLayoutEffect(() => {
    const el = ref.current
    const caret = pendingCaret.current
    if (dictation.active || caret === null || !el) return
    pendingCaret.current = null
    // Fokus nur zurückholen, wenn er nicht inzwischen woanders liegt (spätes Endergebnis nach Klick in ein anderes Feld)
    const elsewhere = document.activeElement && document.activeElement !== document.body && document.activeElement !== el
    if (!elsewhere) el.focus()
    el.setSelectionRange(caret, caret)
  }, [dictation.active, text])
  useEffect(() => {
    if (!dictation.active) return
    liveRef.current?.focus()
    // Escape verwirft den diktierten Teil auch, wenn der Fokus woanders liegt
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      dictation.discard()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dictation.active])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(size === 'lg' ? 260 : 220, el.scrollHeight) + 'px'
  }, [text, size, dictation.active])
  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])
  useEffect(() => {
    if (initial !== undefined) setText(initial)
  }, [initial])
  useEffect(() => {
    if (!initialTags) return
    // Startseite wie addTag: eine Art-Pille ersetzt nur die vorige Art, Skill- und Connector-Pillen bleiben
    if (addInitialTags) setTags((list) => [...list.filter((x) => !initialTags.some((it) => x.kind === it.kind && (x.id === it.id || it.kind === 'create'))), ...initialTags])
    else setTags(initialTags)
    ref.current?.focus()
  }, [initialTags])
  useEffect(() => {
    if (quote === undefined) return
    setText((prev) => quote + prev)
    ref.current?.focus()
  }, [quote])
  // Kontext aus einem Artefakt (z. B. Auswahl im Board-Editor) als Anhang übernehmen
  const ctxKey = chatKey(connectorPick)
  useEffect(() => {
    if (!ctxKey) return
    const take = () => {
      const list = takeChatContext(ctxKey)
      if (!list.length) return
      setAttachments((a) => [
        ...a,
        ...list.flatMap<Attachment>((c, i) => [
          ...(c.image ? [{ id: c.image.path, kind: 'image', path: c.image.path, name: c.image.name } satisfies Attachment] : []),
          { id: `ctx:${Date.now()}:${i}`, kind: 'doc', label: c.label, content: c.content }
        ])
      ])
      requestAnimationFrame(() => ref.current?.focus())
    }
    take()
    return onChatContext((k) => k === ctxKey && take())
  }, [ctxKey])

  const send = async () => {
    // Senden während des Diktats: aktuellen Stand übernehmen und die Aufnahme beenden
    const said = dictation.takeNow().trim()
    if ((!said && !attachments.length && !replies.length) || disabled) return
    const full = joinAttachments(joinTags(joinReplies(replies, said) || 'Siehe Anhänge.', tags), attachments)
    const keep = attachments
    const keepTags = tags
    const keepReplies = replies
    setText('')
    setAttachments([])
    setTags([])
    setReplies([])
    const res = await onSend(full)
    if (res === false) {
      setText(said)
      setAttachments(keep)
      setTags(keepTags)
      setReplies(keepReplies)
    }
  }

  // ---------- Pillen ----------
  /** Eine Pille je Art und Name; eine neue Erstellen-Pille ersetzt die vorige (es gibt nur einen Auftrag zum Erstellen). */
  const addTag = (tag: MessageTag) => {
    setTags((list) => [...list.filter((x) => !(x.kind === tag.kind && (x.id === tag.id || tag.kind === 'create'))), tag])
    requestAnimationFrame(() => ref.current?.focus())
  }
  const removeTag = (i: number) => {
    setTags((list) => list.filter((_, j) => j !== i))
    requestAnimationFrame(() => ref.current?.focus())
  }
  const skillDescriptions = new Map((pickSkills ?? []).map((s) => [`skill:${s.name}`, s.description] as const))
  /** Skill, Connector oder Plugin per Pille: für diesen Thread/Entwurf auch einschalten, sonst kennt die Harness ihn nicht. */
  const enableFor = (kind: 'skill' | 'connector' | 'plugin', key: string) => {
    if (!connectorPick) return
    if (kind === 'skill') void act('hub.skills.setForPick', connectorPick, key, true).then((r) => r && setPickSkills(r))
    else if (kind === 'plugin') void act('hub.plugins.setForPick', connectorPick, key, true).then((r) => r && setPickPlugins(r))
    else void act('hub.connectors.setForPick', connectorPick, key, true).then((r) => r && setPickConnectors(r))
  }
  type SlashItem = { key: string; label: string; sub: string; swatch: ReactNode; pick: () => void }
  const slashQuery = /^\/(\S*)$/.exec(text)?.[1]
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashClosed, setSlashClosed] = useState(false)
  useEffect(() => {
    setSlashIndex(0)
    setSlashClosed(false)
  }, [slashQuery])
  const slashItems: SlashItem[] =
    slashQuery === undefined
      ? []
      : [
          ...TAG_TILES.map<SlashItem>((tile) => ({ key: `create:${tile.id}`, label: tile.label, sub: t('Create', undefined, 'tag'), swatch: <TypeSwatch color={tile.color} icon={tile.icon} size={18} />, pick: () => addTag(createTag(tile)) })),
          ...(pickSkills ?? [])
            .filter((s) => !s.unavailable)
            .map<SlashItem>((s) => ({ key: `skill:${s.name}`, label: s.name, sub: 'Skill', swatch: <BookOpen size={15} className="text-text2" />, pick: () => (s.on || enableFor('skill', s.name), addTag(skillTag(s.name))) })),
          ...(pickPlugins ?? [])
            .filter((p) => !p.unavailable)
            .map<SlashItem>((p) => ({ key: `plugin:${p.id}`, label: p.name, sub: p.onlyClaude ? t('Plugin · Claude Code only') : 'Plugin', swatch: <Puzzle size={15} className="text-text2" />, pick: () => (p.on || enableFor('plugin', p.id), addTag(pluginTag(p.id, p.name))) })),
          ...(pickConnectors ?? [])
            .filter((c) => !c.unavailable)
            .map<SlashItem>((c) => ({ key: `connector:${c.id}`, label: c.name, sub: 'Connector', swatch: <Plug size={15} className="text-text2" />, pick: () => (c.on || enableFor('connector', c.id), addTag(connectorTag(c.name))) }))
        ].filter((x) => !slashQuery || x.label.toLowerCase().includes(slashQuery.toLowerCase()) || x.sub.toLowerCase().startsWith(slashQuery.toLowerCase()))
  const slashOpen = slashItems.length > 0 && !slashClosed && !disabled
  const slashListId = `slash-${useId().replace(/:/g, '')}`
  const pickSlash = (item: SlashItem) => {
    setText('')
    item.pick()
  }

  /** Kopiert Dateien in den Anhang-Ordner (bleiben erhalten, auch wenn das Original verschwindet) und zeigt sie als Kacheln. */
  const importPaths = async (paths: string[]) => {
    if (!paths.length) return
    const res = await invoke('attachments.import', paths, projectId ?? null).catch((e) => (toast.error(friendlyError(e)), []))
    const ok = res.filter((r) => r.path)
    for (const r of res.filter((x) => x.error)) toast.error(`${r.name}: ${r.error}`)
    setAttachments((a) => [...a, ...ok.map<Attachment>((r) => ({ id: r.path!, kind: isImagePath(r.name) ? 'image' : 'file', path: r.path!, name: r.name, size: r.size }))])
    ref.current?.focus()
    // Seitenzahl für PDFs nachreichen (Kachel zeigt „PDF · 2 Seiten“ wie an der gesendeten Nachricht)
    const pdfs = ok.filter((r) => /\.pdf$/i.test(r.name)).map((r) => r.path!)
    if (pdfs.length) {
      const infos = await invoke('attachments.info', pdfs).catch(() => [])
      setAttachments((list) => list.map((x) => ({ ...x, pages: infos.find((i) => x.kind !== 'doc' && i.path === x.path)?.pages ?? x.pages })))
    }
  }

  const addFiles = async (kind: 'files' | 'images') => {
    const paths = await invoke('ui.pickFiles', kind).catch(() => [] as string[])
    await importPaths(paths)
  }

  /** Daten ohne Pfad in Stücken an den Hauptprozess (keine Größengrenze, nie die ganze Datei auf einmal im Speicher) */
  const saveData = async (f: File, name: string): Promise<{ name: string; error?: string; path?: string; size?: number }> => {
    const start = await invoke('attachments.dataStart', name, projectId ?? null)
    if ('error' in start) return { name, error: start.error }
    try {
      for (let at = 0; at < f.size; at += ATTACHMENT_DATA_CHUNK) {
        const chunk = new Uint8Array(await f.slice(at, at + ATTACHMENT_DATA_CHUNK).arrayBuffer())
        if (!(await invoke('attachments.dataAppend', start.id, chunk))) return { name, error: t('not saved') }
      }
      return await invoke('attachments.dataFinish', start.id)
    } catch (e) {
      await invoke('attachments.dataAbort', start.id).catch(() => undefined)
      throw e
    }
  }

  /** Gezogene oder eingefügte Dateien: mit Pfad kopieren, ohne Pfad (Screenshot aus der Zwischenablage) als Daten speichern. */
  const addDropped = async (files: File[]) => {
    const withPath: string[] = []
    for (const f of files) {
      const p = pathForFile(f)
      if (p) withPath.push(p)
      else {
        const ext = f.type === 'image/jpeg' ? 'jpg' : (f.type.split('/')[1] ?? 'png')
        const name = f.name || `${t('Image')}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`
        const r = await saveData(f, name).catch((e) => ({ name, error: friendlyError(e), path: undefined, size: undefined }))
        if (r.error || !r.path) toast.error(`${r.name || name}: ${r.error ?? t('not saved')}`)
        else setAttachments((a) => [...a, { id: r.path!, kind: f.type.startsWith('image/') ? 'image' : 'file', path: r.path!, name: r.name, size: r.size }])
      }
    }
    await importPaths(withPath)
  }
  const [dragOver, setDragOver] = useState(false)

  // Oben: was der Harness zusätzlich zur Verfügung steht (Connectors; Skills und Plugins folgen hier), darunter Anhänge
  const plusItems = (): MenuEntry[] => [
    {
      label: t('Create something'),
      icon: <Sparkles size={15} />,
      submenu: [
        { kind: 'label', label: t('As a task for this message') },
        ...TAG_TILES.map((tile): MenuEntry => ({ id: `create-${tile.id}`, label: tile.label, icon: <TypeSwatch color={tile.color} icon={tile.icon} size={18} />, checked: tags.some((x) => x.kind === 'create' && x.id === tile.id), onSelect: () => addTag(createTag(tile)) }))
      ]
    },
    ...extensionItems(),
    { label: t('Add files'), icon: <Paperclip size={15} />, onSelect: () => void addFiles('files') },
    { label: t('Add images'), icon: <ImageIcon size={15} />, onSelect: () => void addFiles('images') },
    projectId
      ? { label: t('Context from the project'), icon: <BookText size={15} />, submenu: [{ kind: 'custom', id: 'ctx', render: (close) => <ContextPicker projectId={projectId} onPick={(a) => (setAttachments((l) => [...l, a]), close())} /> }] }
      : { label: t('Context from the project'), icon: <BookText size={15} />, disabled: t('Only in a project') }
  ]

  function extensionItems(): MenuEntry[] {
    const sections = [connectorItems(), skillItems(), pluginItems()].filter((s) => s.length)
    return sections.length ? [...sections.flat(), { kind: 'separator' }] : []
  }

  function pluginItems(): MenuEntry[] {
    const pick = connectorPick
    // Der Koordinator bekommt keine Plugins
    if (!pick || pick.kind === 'coordinator') return []
    const list = pickPlugins ?? []
    const sub: MenuEntry[] = list.length
      ? [
          { kind: 'label', label: pick.kind === 'thread' ? t('Only in this thread, from the next message') : t('For this new chat') },
          ...list.map(
            (p): MenuEntry => ({
              id: `plugin-${p.id}`,
              label: p.name,
              checked: p.on && !p.unavailable,
              keepOpen: true,
              disabled: p.unavailable ?? false,
              hint: p.onlyClaude ? t('Claude only') : undefined,
              onSelect: () => void act('hub.plugins.setForPick', pick, p.id, !p.on).then((r) => r && setPickPlugins(r))
            })
          ),
          { kind: 'separator' },
          { label: t('Manage plugins …'), onSelect: () => store.openSettings('plugins') }
        ]
      : [{ label: t('Add plugins …'), description: t('Import from Claude Code or install from a marketplace'), onSelect: () => store.openSettings('plugins') }]
    const active = list.filter((p) => p.on && !p.unavailable).length
    return [{ label: 'Plugins', icon: <Puzzle size={15} />, hint: list.length ? `${active}/${list.length}` : undefined, submenu: sub }]
  }

  function skillItems(): MenuEntry[] {
    const pick = connectorPick
    if (!pick) return []
    const list = pickSkills ?? []
    const scopeLabel = pick.kind === 'thread' ? t('Only in this thread, from the next message') : pick.kind === 'draft' ? t('For this new chat') : t('For the coordinator')
    const sub: MenuEntry[] = list.length
      ? [
          { kind: 'label', label: scopeLabel },
          ...list.map(
            (s): MenuEntry => ({
              id: `skill-${s.name}`,
              label: s.name,
              checked: s.on && !s.unavailable,
              keepOpen: true,
              disabled: s.unavailable ?? false,
              hint: tokenText(s.tokens),
              onSelect: () => void act('hub.skills.setForPick', pick, s.name, !s.on).then((r) => r && setPickSkills(r))
            })
          ),
          { kind: 'separator' },
          { label: t('Manage skills …'), onSelect: () => store.openSettings('skills') }
        ]
      : [{ label: t('Add skills …'), description: t('Import from Claude Code, Codex & co. or create your own'), onSelect: () => store.openSettings('skills') }]
    const active = list.filter((s) => s.on && !s.unavailable).length
    return [{ label: 'Skills', icon: <BookOpen size={15} />, hint: list.length ? `${active}/${list.length}` : undefined, submenu: sub }]
  }

  function connectorItems(): MenuEntry[] {
    const pick = connectorPick
    if (!pick) return []
    const list = pickConnectors ?? []
    const scopeLabel =
      pick.kind === 'thread' ? t('Only in this thread, from the next message') : pick.kind === 'draft' ? t('For this new chat') : t('For the coordinator – read-only tools only')
    const sub: MenuEntry[] = list.length
      ? [
          { kind: 'label', label: scopeLabel },
          ...list.map(
            (c): MenuEntry => ({
              id: `con-${c.id}`,
              label: c.name,
              checked: c.on && !c.unavailable,
              keepOpen: true,
              disabled: c.unavailable ?? false,
              hint: c.tokens > 0 ? tokenText(c.tokens) : undefined,
              onSelect: () => void act('hub.connectors.setForPick', pick, c.id, !c.on).then((r) => r && setPickConnectors(r))
            })
          ),
          { kind: 'separator' },
          { label: t('Manage connectors …'), onSelect: () => store.openSettings('connectors') }
        ]
      : [{ label: t('Add connectors …'), description: t('Catalog, your own servers, import from CLIs'), onSelect: () => store.openSettings('connectors') }]
    const active = list.filter((c) => c.on && !c.unavailable).length
    return [{ label: 'Connectors', icon: <Plug size={15} />, hint: list.length ? `${active}/${list.length}` : undefined, submenu: sub }]
  }

  const showStop = busy && onStop && !text.trim() && !replies.length && !dictation.active
  const canSend = (!!text.trim() || attachments.length > 0 || replies.length > 0 || (dictation.active && !!dictation.state.interim.trim())) && !disabled
  const live = display(dictation.state)
  const lg = size === 'lg'
  const sm = size === 'sm'
  // Steht eine Erstellen-Pille, fragt das Feld nach dem Thema („Was soll entworfen werden?“)
  const createPlaceholder = tags.map((x) => tagLook(x).placeholder).find(Boolean)
  const shownPlaceholder = createPlaceholder ?? placeholder
  const fieldCls = cx(
          'min-w-0 resize-none border-0 bg-transparent px-1 text-ink outline-none placeholder:text-faint disabled:cursor-not-allowed',
          lg ? 'min-h-[48px] text-[16px] leading-[1.5]' : sm ? 'text-[14px] leading-[1.45]' : 'min-h-[26px] text-[15px] leading-[1.5]'
        )

  return (
    <div
      className={cx(
        'relative flex flex-col border border-line2 bg-surface transition-shadow focus-within:border-line3',
        lg ? 'gap-3 rounded-[20px] px-4 pt-4 pb-3 shadow-[0_4px_20px_rgba(0,0,0,0.05)]' : sm ? 'gap-2 rounded-[16px] px-3 pt-2.5 pb-2' : 'gap-2.5 rounded-[18px] px-3.5 pt-3 pb-2.5 shadow-[0_2px_10px_rgba(0,0,0,0.04)]',
        'focus-within:shadow-[0_4px_22px_rgba(0,0,0,0.08)]',
        dragOver && 'border-accent! bg-hover'
      )}
      onDragOver={(e) => {
        if (disabled || noFiles || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
      }}
      onDrop={(e) => {
        if (disabled || noFiles || !e.dataTransfer.files.length) return
        e.preventDefault()
        setDragOver(false)
        void addDropped([...e.dataTransfer.files])
      }}
      onPaste={(e) => {
        // Bilder und Dateien aus der Zwischenablage (z. B. Screenshot) als Anhang; reiner Text bleibt normales Einfügen
        const files = [...e.clipboardData.files]
        if (disabled || noFiles || !files.length) return
        e.preventDefault()
        void addDropped(files)
      }}
    >
      {(attachments.length > 0 || replies.length > 0) && (
        <div className="flex max-h-[220px] flex-wrap gap-2 overflow-y-auto pt-1.5 pr-1.5">
          {replies.map((r) => (
            <ReplyTile key={r.id} answer={r} onRemove={() => setReplies((l) => l.filter((x) => x.id !== r.id))} />
          ))}
          {attachments.map((a) => (
            <AttachmentTile key={a.id} a={a} info={a.kind === 'doc' ? undefined : { path: a.path, exists: true, size: a.size ?? null, type: a.kind === 'image' ? 'image' : 'file', pages: a.pages ?? null }} onRemove={() => setAttachments((l) => l.filter((x) => x.id !== a.id))} />
          ))}
        </div>
      )}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label={t('Tasks')}>
          {tags.map((tag, i) => (
            <TagPill
              key={`${tag.kind}:${tag.id}`}
              tag={tag}
              size={size}
              descriptions={skillDescriptions}
              onRemove={() => removeTag(i)}
              onReplace={(next) => setTags((list) => list.map((x, j) => (j === i ? next : x)))}
            />
          ))}
        </div>
      )}
      {projectId && projectId !== INBOX_PROJECT_ID && tags.some((x) => x.kind === 'create' && x.id === 'document') && <DocTemplateRow projectId={projectId} />}
      {slashOpen && (
        <div id={slashListId} role="listbox" aria-label={t('Tasks and tools')} className="absolute right-2 bottom-[calc(100%+6px)] left-2 z-30 flex max-h-[300px] flex-col overflow-y-auto rounded-xl border border-line bg-pop p-1 shadow-pop">
          {slashItems.map((item, i) => (
            <button
              key={item.key}
              id={`${slashListId}-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === slashIndex}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setSlashIndex(i)}
              onClick={() => pickSlash(item)}
              className={cx('flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[14px] text-ink', i === slashIndex && 'bg-hover')}
            >
              <span className="flex w-[18px] flex-none justify-center">{item.swatch}</span>
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="flex-none text-xs text-muted">{item.sub}</span>
            </button>
          ))}
        </div>
      )}
      {dictation.active ? (
        <div
          ref={liveRef}
          tabIndex={0}
          role="textbox"
          aria-readonly
          aria-label={t('Dictation in progress')}
          aria-live="polite"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void send()
            }
          }}
          className={cx(fieldCls, 'cursor-text overflow-y-auto break-words whitespace-pre-wrap', lg ? 'max-h-[260px]' : 'max-h-[220px]')}
        >
          {live.before}
          {live.interim && <span className="text-muted italic">{live.interim}</span>}
          {live.after}
          {!live.before && !live.interim && !live.after && <span className="text-faint">{t('Speak now …')}</span>}
        </div>
      ) : (
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={disabled}
        aria-label={shownPlaceholder}
        placeholder={shownPlaceholder}
        role="combobox"
        aria-multiline
        aria-autocomplete="list"
        aria-expanded={slashOpen}
        aria-controls={slashOpen ? slashListId : undefined}
        aria-activedescendant={slashOpen ? `${slashListId}-${Math.min(slashIndex, slashItems.length - 1)}` : undefined}
        onChange={(e) => setText(e.target.value)}
        onSelect={(e) => (caretRef.current = e.currentTarget.selectionStart)}
        onFocus={onFocus}
        onKeyDown={(e) => {
          if (slashOpen && !e.nativeEvent.isComposing) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const d = e.key === 'ArrowDown' ? 1 : -1
              setSlashIndex((i) => (i + d + slashItems.length) % slashItems.length)
              return
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault()
              pickSlash(slashItems[Math.min(slashIndex, slashItems.length - 1)])
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              setSlashClosed(true)
              return
            }
          }
          // Rücktaste mit dem Cursor ganz vorn entfernt die letzte Pille (wie bei Empfängern in Mail)
          if (e.key === 'Backspace' && tags.length && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
            e.preventDefault()
            removeTag(tags.length - 1)
            return
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
        className={fieldCls}
      />
      )}
      <div className="flex items-center gap-1.5">
        {!noFiles && <MenuButton
          label={t('Add: files, images, context')}
          items={plusItems}
          onOpenChange={(open) => open && loadPickConnectors()}
          placement="top-start"
          width={250}
          className={cx('flex flex-none items-center justify-center rounded-lg border border-line2 text-text2 hover:bg-hover hover:text-ink', sm ? 'h-7 w-7' : 'h-8 w-8')}
        >
          <Plus size={sm ? 16 : 17} strokeWidth={1.8} />
        </MenuButton>}
        {dictation.active && <LevelMeter source={dictation.levels} className="mx-1.5 min-w-0 flex-1" />}
        <div className="ml-auto flex min-w-0 items-center gap-1">
          {!dictation.active && footer}
          {dictation.active ? (
            <button
              key="dictation-stop"
              aria-label={t('Stop dictation')}
              title={t('Stop dictation – the text stays in the field (Esc discards it)')}
              disabled={dictation.state.phase === 'stopping'}
              onClick={() => dictation.stop()}
              className={cx(
                'flex flex-none items-center justify-center bg-faint text-accent-fg transition-[filter] hover:brightness-95 disabled:opacity-60 dark:hover:brightness-125',
                sm ? 'h-7 w-7 rounded-lg' : 'h-8 w-8 rounded-[10px]'
              )}
            >
              <span className="h-[9px] w-[9px] rounded-[2px] bg-current" />
            </button>
          ) : (
          <button
            key="dictation-mic"
            // Fokus bleibt im Feld, damit das Diktat an der Cursor-Stelle landet
            onMouseDown={(e) => e.preventDefault()}
            aria-label={dictation.listening ? t('Stop dictation') : t('Dictate')}
            title={dictation.hint ?? (dictation.listening ? t('Stop dictation') : t('Dictate'))}
            disabled={dictation.broken || disabled}
            onClick={() => (dictation.listening ? dictation.stop() : dictation.start())}
            className={cx(
              'flex flex-none items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
              sm ? 'h-7 w-7' : 'h-8 w-8',
              dictation.listening && 'bg-accent-soft text-accent'
            )}
          >
            <Mic size={sm ? 15 : 16} />
          </button>
          )}
          <button
            aria-label={showStop ? t('Stop') : t('Send')}
            title={showStop ? t('Stop') : t('Send (Enter)')}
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
  if (!items) return <div className="px-2.5 py-2 text-[13px] text-muted">{t('Loading …', undefined, 'menu')}</div>
  if (!items.length) return <div className="px-2.5 py-2 text-[13px] text-muted">{t('No docs or memory in the project yet.')}</div>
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

/** Unter der Pille „Dokumente“: die festen Doc-Vorlagen, dezent – legt das Doc im Projekt an und öffnet es. */
function DocTemplateRow({ projectId }: { projectId: string }) {
  const s = useStore()
  const project = s.projects.find((p) => p.id === projectId)
  if (!project) return null
  const create = async (tpl: (typeof DOC_TEMPLATES)[number]) => {
    const doc = await act('hub.docs.create', projectId, tpl.title)
    if (!doc) return
    await act('hub.docs.save', doc.id, { content: tpl.content(project.name) })
    toast.success(t('Doc “{title}” created', { title: tpl.title }))
    s.openDoc(projectId, doc.id)
  }
  return (
    <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto text-xs whitespace-nowrap text-muted" aria-label={t('Templates for documents')}>
      <span className="flex-none">{t('Template:')}</span>
      {DOC_TEMPLATES.map((tpl) => (
        <button
          key={tpl.title}
          type="button"
          title={tpl.description}
          onClick={() => void create(tpl)}
          className="flex-none rounded-md border border-line px-2 py-[2px] text-text2 transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-[0_0_0_2px_var(--c-accent)] focus-visible:outline-none"
        >
          {tpl.title}
        </button>
      ))}
    </div>
  )
}
