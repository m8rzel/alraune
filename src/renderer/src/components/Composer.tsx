// Eingabefeld nach claude.ai: Textfeld oben, darunter links „+“ (Dateien, Bilder, Kontext), rechts die Fußzeile
// (Harness/Modell/Aufwand, Nutzungsring), Diktieren und Senden bzw. Stopp. Enter sendet, Shift+Enter bricht um.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, BookOpen, BookText, Image as ImageIcon, Mic, Paperclip, Plug, Plus, Puzzle, Sparkles } from 'lucide-react'
import type { DictationAvailability, DictationEvent } from '@shared/api/dictation'
import { ATTACHMENT_MAX_BYTES, isImagePath, joinAttachments, type MessageAttachment } from '@shared/attachments'
import { joinTags, type MessageTag } from '@shared/tags'
import { act, friendlyError, invoke, onUiEvent, pathForFile } from '../lib/api'
import { chatKey, onChatContext, takeChatContext } from '../lib/chatContext'
import { useStore } from '../lib/store'
import type { ConnectorPick, PluginPickItem, SkillPickItem, ThreadConnector } from '@shared/api/hub'
import { AttachmentTile } from './Attachments'
import { cx, tokenText } from '../lib/format'
import { toast } from '../lib/toast'
import { MenuButton, type MenuEntry } from './Menu'
import { TypeSwatch } from './library/types'
import { connectorTag, createTag, skillTag, TAG_TILES, TagPill, tagLook } from './composer/Tags'

/** Anhang im Eingabefeld: Datei/Bild (schon in den Anhang-Ordner kopiert) oder Kontext-Dokument. */
type Attachment = MessageAttachment & { id: string; size?: number; pages?: number | null }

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
  /** Pillen beim Öffnen (z. B. „Design“ aus „Etwas Neues erstellen“). */
  initialTags?: MessageTag[]
  /** Projekt für „Kontext“ im Plus-Menü. */
  projectId?: string | null
  /** Eingabefeld bekommt den Fokus (z. B. Harness vorwärmen). */
  onFocus?: () => void
  /** Wofür im Plus-Menü Connectors gewählt werden (Thread, neuer Chat, Koordinator); ohne: kein Eintrag. */
  connectorPick?: ConnectorPick | null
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

export function Composer({ placeholder, onSend, busy, onStop, disabled, size = 'md', footer, autoFocus, initial, initialTags, projectId, onFocus, connectorPick }: Props) {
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
  useEffect(() => {
    if (initialTags) setTags(initialTags)
  }, [initialTags])
  // Kontext aus einem Artefakt (z. B. Auswahl im Board-Editor) als Anhang übernehmen
  const ctxKey = chatKey(connectorPick)
  useEffect(() => {
    if (!ctxKey) return
    const take = () => {
      const list = takeChatContext(ctxKey)
      if (!list.length) return
      setAttachments((a) => [...a, ...list.map<Attachment>((c, i) => ({ id: `ctx:${Date.now()}:${i}`, kind: 'doc', label: c.label, content: c.content }))])
      requestAnimationFrame(() => ref.current?.focus())
    }
    take()
    return onChatContext((k) => k === ctxKey && take())
  }, [ctxKey])

  const send = async () => {
    const t = text.trim()
    if ((!t && !attachments.length) || disabled) return
    const full = joinAttachments(joinTags(t || 'Siehe Anhänge.', tags), attachments)
    const keep = attachments
    const keepTags = tags
    setText('')
    setAttachments([])
    setTags([])
    const res = await onSend(full)
    if (res === false) {
      setText(t)
      setAttachments(keep)
      setTags(keepTags)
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
  /** Skill oder Connector per Pille: für diesen Thread/Entwurf auch einschalten, sonst kennt die Harness ihn nicht. */
  const enableFor = (kind: 'skill' | 'connector', key: string) => {
    if (!connectorPick) return
    if (kind === 'skill') void act('hub.skills.setForPick', connectorPick, key, true).then((r) => r && setPickSkills(r))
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
          ...TAG_TILES.map<SlashItem>((t) => ({ key: `create:${t.id}`, label: t.label, sub: 'Erstellen', swatch: <TypeSwatch color={t.color} icon={t.icon} size={18} />, pick: () => addTag(createTag(t)) })),
          ...(pickSkills ?? [])
            .filter((s) => !s.unavailable)
            .map<SlashItem>((s) => ({ key: `skill:${s.name}`, label: s.name, sub: 'Skill', swatch: <BookOpen size={15} className="text-text2" />, pick: () => (s.on || enableFor('skill', s.name), addTag(skillTag(s.name))) })),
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

  /** Gezogene oder eingefügte Dateien: mit Pfad kopieren, ohne Pfad (Screenshot aus der Zwischenablage) als Daten speichern. */
  const addDropped = async (files: File[]) => {
    const withPath: string[] = []
    for (const f of files) {
      const p = pathForFile(f)
      if (p) withPath.push(p)
      else if (f.size > ATTACHMENT_MAX_BYTES) toast.error(`${f.name || 'Datei'}: Zu groß (höchstens ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)} MB)`)
      else {
        const buf = new Uint8Array(await f.arrayBuffer())
        let bin = ''
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
        const ext = f.type === 'image/jpeg' ? 'jpg' : (f.type.split('/')[1] ?? 'png')
        const r = await invoke('attachments.saveData', f.name || `Bild-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`, btoa(bin), projectId ?? null).catch((e) => ({ name: f.name, error: friendlyError(e), path: undefined, size: undefined }))
        if (r.error || !r.path) toast.error(`${r.name}: ${r.error ?? 'nicht gespeichert'}`)
        else setAttachments((a) => [...a, { id: r.path!, kind: f.type.startsWith('image/') ? 'image' : 'file', path: r.path!, name: r.name, size: r.size }])
      }
    }
    await importPaths(withPath)
  }
  const [dragOver, setDragOver] = useState(false)

  // Oben: was der Harness zusätzlich zur Verfügung steht (Connectors; Skills und Plugins folgen hier), darunter Anhänge
  const plusItems = (): MenuEntry[] => [
    {
      label: 'Etwas erstellen',
      icon: <Sparkles size={15} />,
      submenu: [
        { kind: 'label', label: 'Als Auftrag für diese Nachricht' },
        ...TAG_TILES.map((t): MenuEntry => ({ id: `create-${t.id}`, label: t.label, icon: <TypeSwatch color={t.color} icon={t.icon} size={18} />, checked: tags.some((x) => x.kind === 'create' && x.id === t.id), onSelect: () => addTag(createTag(t)) }))
      ]
    },
    ...extensionItems(),
    { label: 'Dateien hinzufügen', icon: <Paperclip size={15} />, onSelect: () => void addFiles('files') },
    { label: 'Bilder hinzufügen', icon: <ImageIcon size={15} />, onSelect: () => void addFiles('images') },
    projectId
      ? { label: 'Kontext aus dem Projekt', icon: <BookText size={15} />, submenu: [{ kind: 'custom', id: 'ctx', render: (close) => <ContextPicker projectId={projectId} onPick={(a) => (setAttachments((l) => [...l, a]), close())} /> }] }
      : { label: 'Kontext aus dem Projekt', icon: <BookText size={15} />, disabled: 'Nur in einem Projekt' }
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
          { kind: 'label', label: pick.kind === 'thread' ? 'Nur in diesem Thread, ab der nächsten Nachricht' : 'Für diesen neuen Chat' },
          ...list.map(
            (p): MenuEntry => ({
              id: `plugin-${p.id}`,
              label: p.name,
              checked: p.on && !p.unavailable,
              keepOpen: true,
              disabled: p.unavailable ?? false,
              hint: p.onlyClaude ? 'nur Claude' : undefined,
              onSelect: () => void act('hub.plugins.setForPick', pick, p.id, !p.on).then((r) => r && setPickPlugins(r))
            })
          ),
          { kind: 'separator' },
          { label: 'Plugins verwalten …', onSelect: () => store.go('plugins') }
        ]
      : [{ label: 'Plugins hinzufügen …', description: 'Aus Claude Code übernehmen oder aus einem Marktplatz installieren', onSelect: () => store.go('plugins') }]
    const active = list.filter((p) => p.on && !p.unavailable).length
    return [{ label: 'Plugins', icon: <Puzzle size={15} />, hint: list.length ? `${active}/${list.length}` : undefined, submenu: sub }]
  }

  function skillItems(): MenuEntry[] {
    const pick = connectorPick
    if (!pick) return []
    const list = pickSkills ?? []
    const scopeLabel = pick.kind === 'thread' ? 'Nur in diesem Thread, ab der nächsten Nachricht' : pick.kind === 'draft' ? 'Für diesen neuen Chat' : 'Für den Koordinator'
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
          { label: 'Skills verwalten …', onSelect: () => store.go('skills') }
        ]
      : [{ label: 'Skills hinzufügen …', description: 'Aus Claude Code, Codex & Co. übernehmen oder selbst anlegen', onSelect: () => store.go('skills') }]
    const active = list.filter((s) => s.on && !s.unavailable).length
    return [{ label: 'Skills', icon: <BookOpen size={15} />, hint: list.length ? `${active}/${list.length}` : undefined, submenu: sub }]
  }

  function connectorItems(): MenuEntry[] {
    const pick = connectorPick
    if (!pick) return []
    const list = pickConnectors ?? []
    const scopeLabel =
      pick.kind === 'thread' ? 'Nur in diesem Thread, ab der nächsten Nachricht' : pick.kind === 'draft' ? 'Für diesen neuen Chat' : 'Für den Koordinator – nur lesende Werkzeuge'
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
          { label: 'Connectors verwalten …', onSelect: () => store.go('connectors') }
        ]
      : [{ label: 'Connectors hinzufügen …', description: 'Katalog, eigene Server, aus CLIs übernehmen', onSelect: () => store.go('connectors') }]
    const active = list.filter((c) => c.on && !c.unavailable).length
    return [{ label: 'Connectors', icon: <Plug size={15} />, hint: list.length ? `${active}/${list.length}` : undefined, submenu: sub }]
  }

  const showStop = busy && onStop && !text.trim()
  const canSend = (!!text.trim() || attachments.length > 0) && !disabled
  const lg = size === 'lg'
  const sm = size === 'sm'
  // Steht eine Erstellen-Pille, fragt das Feld nach dem Thema („Was soll entworfen werden?“)
  const createPlaceholder = tags.map((x) => tagLook(x).placeholder).find(Boolean)
  const shownPlaceholder = createPlaceholder ?? placeholder

  return (
    <div
      className={cx(
        'relative flex flex-col border border-line2 bg-surface transition-shadow focus-within:border-line3',
        lg ? 'gap-3 rounded-[20px] px-4 pt-4 pb-3 shadow-[0_4px_20px_rgba(0,0,0,0.05)]' : sm ? 'gap-2 rounded-[16px] px-3 pt-2.5 pb-2' : 'gap-2.5 rounded-[18px] px-3.5 pt-3 pb-2.5 shadow-[0_2px_10px_rgba(0,0,0,0.04)]',
        'focus-within:shadow-[0_4px_22px_rgba(0,0,0,0.08)]',
        dragOver && 'border-accent! bg-hover'
      )}
      onDragOver={(e) => {
        if (disabled || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
      }}
      onDrop={(e) => {
        if (disabled || !e.dataTransfer.files.length) return
        e.preventDefault()
        setDragOver(false)
        void addDropped([...e.dataTransfer.files])
      }}
      onPaste={(e) => {
        // Bilder und Dateien aus der Zwischenablage (z. B. Screenshot) als Anhang; reiner Text bleibt normales Einfügen
        const files = [...e.clipboardData.files]
        if (disabled || !files.length) return
        e.preventDefault()
        void addDropped(files)
      }}
    >
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {attachments.map((a) => (
            <AttachmentTile key={a.id} a={a} info={a.kind === 'doc' ? undefined : { path: a.path, exists: true, size: a.size ?? null, type: a.kind === 'image' ? 'image' : 'file', pages: a.pages ?? null }} onRemove={() => setAttachments((l) => l.filter((x) => x.id !== a.id))} />
          ))}
        </div>
      )}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Aufträge">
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
      {slashOpen && (
        <div id={slashListId} role="listbox" aria-label="Aufträge und Werkzeuge" className="absolute right-2 bottom-[calc(100%+6px)] left-2 z-30 flex max-h-[300px] flex-col overflow-y-auto rounded-xl border border-line bg-pop p-1 shadow-pop">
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
          onOpenChange={(open) => open && loadPickConnectors()}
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
