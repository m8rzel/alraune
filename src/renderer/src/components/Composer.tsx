// Input field after claude.ai: text field on top, below it on the left "+" (files, images, context), on the right the footer
// (harness/model/effort, usage ring), dictation and send or stop. Enter sends, Shift+Enter breaks the line.
import { connectorTitle } from '@shared/connector-accounts'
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
import { LinkField, type LinkFieldHandle } from './composer/LinkField'
import { LevelMeter, type LevelSource } from './composer/LevelMeter'
import { connectorTag, createTag, pluginTag, skillTag, TAG_TILES, TagPill, tagLook } from './composer/Tags'

/** Attachment in the input field: file/image (already copied into the attachments folder) or context document. */
type Attachment = MessageAttachment & { id: string; size?: number; pages?: number | null }

/** Access from outside: collect replies to selected passages. */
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
  /** On the right in the footer, before dictation/send (harness popover, usage ring). */
  footer?: ReactNode
  autoFocus?: boolean
  initial?: string
  /** Quote for "Reply": placed before the already typed text instead of replacing it. */
  quote?: string
  /** Pills on opening (e.g. "Design" from "Create something new"). */
  initialTags?: MessageTag[]
  /** Add initialTags to the existing pills (home page: choose a kind) instead of replacing the list (editing) */
  addInitialTags?: boolean
  /** Project for "Context" in the plus menu. */
  projectId?: string | null
  /** "@Runa" calls her in here (project chat) and is shown as a tag. */
  mentions?: boolean
  /** Input field gets focus (e.g. pre-warm the harness). */
  onFocus?: () => void
  /** What connectors are chosen for in the plus menu (thread, new chat, coordinator); without: no entry. */
  connectorPick?: ConnectorPick | null
  /** No attachments (incognito chat: attachments would otherwise be copied into the data folder) – no plus menu, no dropping/pasting of files. */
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
  // Electron ships the Web Speech class, but without a recognition service behind it: starting then blocks the
  // audio thread instead of reporting an error (observed in the packaged build). There dictation counts as unavailable.
  if (/\bElectron\//.test(navigator.userAgent)) return null
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Remembered once per session: Web Speech didn't work here (Electron without the Google service). */
let dictationBroken = false
const DICTATION_HINT = 'Speech recognition in the browser isn’t available here. Use macOS dictation: click the field and press Fn (or 🌐) twice.'

/** Asked once: is there the native macOS helper? */
let nativeAvailability: Promise<DictationAvailability> | null = null
function loadNativeAvailability(): Promise<DictationAvailability> {
  nativeAvailability ??= invoke('dictation.available').catch(() => ({ available: false }) as DictationAvailability)
  return nativeAvailability
}

const MODEL_HINT_KEY = 'leitstand.dictationModelHint'
/** Once, after the first dictation with the macOS recognition: there is a model that copes with mixed languages. */
async function hintBetterModel(open: () => void): Promise<void> {
  try {
    if (localStorage.getItem(MODEL_HINT_KEY)) return
    localStorage.setItem(MODEL_HINT_KEY, '1')
    if ((await invoke('dictation.settings')).engine === 'system')
      toast.withAction(t('Mixed languages are often misheard. A better speech model is available in the settings.'), t('Settings'), open)
  } catch {
    /* only a hint */
  }
}

/** Where dictation reads and writes text (the input field). */
interface DictationHost {
  get: () => { text: string; caret: number }
  set: (text: string, caret: number) => void
}

/**
 * Dictation: the native macOS helper is preferred (on-device speech recognition). The recognized text appears live in the field
 * (provisional, italic), along with the real input level. Stop accepts the text, Escape discards only the dictated part.
 * Web Speech only as a fallback if the helper is missing (e.g. outside macOS).
 */
export function useDictation(host: DictationHost) {
  const { openSettings } = useStore()
  const [native, setNative] = useState<DictationAvailability | null>(null)
  const [state, setState] = useState<DictationState>(IDLE)
  const stateRef = useRef(state)
  const [webListening, setWebListening] = useState(false)
  const [webBroken, setWebBroken] = useState(dictationBroken || !recognitionCtor())
  const rec = useRef<Recognition | null>(null)
  const session = useRef<string | null>(null)
  /** Events that arrive before the response of dictation.start. */
  const early = useRef<{ sessionId: string; event: DictationEvent }[] | null>(null)
  /** Stop clicked while dictation.start hadn't answered yet. */
  const stopEarly = useRef(false)
  /** Counts starts; cancel, send or teardown increase it, a still running start request then discards its session. */
  const gen = useRef(0)
  // Level outside the React state: only the level display redraws on every value, not the whole field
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
  /** Write the result into the field and end the state. */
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

  /** Handle an event of the own session (only refs and setters, therefore stable). */
  const applyEvent = (ev: DictationEvent): void => {
    const s = stateRef.current
    if (ev.kind === 'ready') update(onReady(s))
    else if (ev.kind === 'partial') update(onPartial(s, ev.text))
    else if (ev.kind === 'level') {
      if (isActive(s)) setLevels(pushLevel(levels.current, ev.value))
    }
    else if (ev.kind === 'final') {
      if (isActive(s)) settle(commit(s, ev.text))
      if (ev.text) void hintBetterModel(() => openSettings('general'))
    } else if (ev.kind === 'error') {
      toast.error(ev.message)
      // What was recognized until then stays (as with an end without a final result)
      if (isActive(s)) settle(commit(s))
    } else if (ev.kind === 'end') {
      session.current = null
      // End without a final result: the last interim state counts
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
      // "Stop" came before the helper was running: catch up now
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

  /** End the running session without waiting for its result (Escape, send). */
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
  /** Stop: recording ends, the text stays editable in the field (the final result still arrives via 'final'). */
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
  /** Escape: discard the dictated part. */
  const discard = (): void => {
    if (!isActive(stateRef.current)) return
    detach()
    settle(cancel(stateRef.current))
  }
  /** Send during recording: accept the current state, end recording, return the whole field text. */
  const takeNow = (): string => {
    // Final result already accepted, just not drawn yet: the field text applies, clear nothing
    if (!isActive(stateRef.current)) return hostRef.current.get().text
    detach()
    return settle(commit(stateRef.current))
  }
  const hint = broken ? (native?.reason ?? t(DICTATION_HINT)) : null
  return { active, state, levels: levelSource, listening: active || webListening, broken, hint, start, stop, discard, takeNow }
}

export function Composer({ handle, placeholder, onSend, busy, onStop, disabled, size = 'md', footer, autoFocus, initial, quote, initialTags, addInitialTags, projectId, mentions, onFocus, connectorPick, noFiles }: Props) {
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
    // Discard a late response from a previous thread/project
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
  // Load on change; additionally when opening the plus menu (onOpenChange)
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
  const ref = useRef<LinkFieldHandle>(null)
  const textRef = useRef(text)
  textRef.current = text
  const liveRef = useRef<HTMLDivElement>(null)
  /** Last cursor position in the field (null = never clicked in → dictation goes to the end). */
  const caretRef = useRef<number | null>(null)
  /** Cursor that is set after dictation as soon as the field is back. */
  const pendingCaret = useRef<number | null>(null)
  const dictation = useDictation({
    get: () => {
      const el = ref.current
      const txt = textRef.current
      const caret = el?.focused ? el.selectionStart : (caretRef.current ?? txt.length)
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
    // Only bring the focus back if it isn't somewhere else by now (late final result after a click into another field)
    const elsewhere = document.activeElement && document.activeElement !== document.body && !el.focused
    if (!elsewhere) el.focus()
    el.setSelectionRange(caret, caret)
  }, [dictation.active, text])
  useEffect(() => {
    if (!dictation.active) return
    liveRef.current?.focus()
    // Escape discards the dictated part even when the focus is elsewhere
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      dictation.discard()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dictation.active])

  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])
  useEffect(() => {
    if (initial !== undefined) setText(initial)
  }, [initial])
  useEffect(() => {
    if (!initialTags) return
    // Home page like addTag: a kind pill only replaces the previous kind, skill and connector pills stay
    if (addInitialTags) setTags((list) => [...list.filter((x) => !initialTags.some((it) => x.kind === it.kind && (x.id === it.id || it.kind === 'create'))), ...initialTags])
    else setTags(initialTags)
    ref.current?.focus()
  }, [initialTags])
  useEffect(() => {
    if (quote === undefined) return
    setText((prev) => quote + prev)
    ref.current?.focus()
  }, [quote])
  // Take over context from an artifact (e.g. a selection in the board editor) as an attachment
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
    // Sending during dictation: accept the current state and end the recording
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

  // ---------- Pills ----------
  /** One pill per kind and name; a new create pill replaces the previous one (there is only one create task). */
  const addTag = (tag: MessageTag) => {
    setTags((list) => [...list.filter((x) => !(x.kind === tag.kind && (x.id === tag.id || tag.kind === 'create'))), tag])
    requestAnimationFrame(() => ref.current?.focus())
  }
  const removeTag = (i: number) => {
    setTags((list) => list.filter((_, j) => j !== i))
    requestAnimationFrame(() => ref.current?.focus())
  }
  const skillDescriptions = new Map((pickSkills ?? []).map((s) => [`skill:${s.name}`, s.description] as const))
  /** Skill, connector or plugin via pill: also enable it for this thread/draft, otherwise the harness doesn't know it. */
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
            .map<SlashItem>((c) => ({ key: `connector:${c.id}`, label: connectorTitle(c), sub: 'Connector', swatch: <Plug size={15} className="text-text2" />, pick: () => (c.on || enableFor('connector', c.id), addTag(connectorTag(c.name, connectorTitle(c)))) }))
        ].filter((x) => !slashQuery || x.label.toLowerCase().includes(slashQuery.toLowerCase()) || x.sub.toLowerCase().startsWith(slashQuery.toLowerCase()))
  const slashOpen = slashItems.length > 0 && !slashClosed && !disabled
  const slashListId = `slash-${useId().replace(/:/g, '')}`
  const pickSlash = (item: SlashItem) => {
    setText('')
    item.pick()
  }

  /** Copies files into the attachments folder (they persist even if the original disappears) and shows them as tiles. */
  const importPaths = async (paths: string[]) => {
    if (!paths.length) return
    const res = await invoke('attachments.import', paths, projectId ?? null).catch((e) => (toast.error(friendlyError(e)), []))
    const ok = res.filter((r) => r.path)
    for (const r of res.filter((x) => x.error)) toast.error(`${r.name}: ${r.error}`)
    setAttachments((a) => [...a, ...ok.map<Attachment>((r) => ({ id: r.path!, kind: isImagePath(r.name) ? 'image' : 'file', path: r.path!, name: r.name, size: r.size }))])
    ref.current?.focus()
    // Supply the page count for PDFs afterwards (tile shows "PDF · 2 pages" as on the sent message)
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

  /** Data without a path in chunks to the main process (no size limit, never the whole file in memory at once) */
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

  /** Dragged or pasted files: copy with a path, store without a path (screenshot from the clipboard) as data. */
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

  // On top: what the harness additionally has available (connectors; skills and plugins follow here), below attachments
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
    // The coordinator gets no plugins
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
              label: connectorTitle(c),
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
  // If a create pill is set, the field asks for the topic ("What should be designed?")
  const createPlaceholder = tags.map((x) => tagLook(x).placeholder).find(Boolean)
  const shownPlaceholder = createPlaceholder ?? placeholder
  const fieldCls = cx(
          'min-w-0 px-1 text-ink outline-none',
          lg ? 'max-h-[260px] min-h-[48px] read-[16px] leading-[1.5]' : sm ? 'max-h-[220px] read-[14px] leading-[1.45]' : 'max-h-[220px] min-h-[26px] read-[15px] leading-[1.5]'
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
        // Images and files from the clipboard (e.g. a screenshot) as an attachment; plain text stays normal pasting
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
          className={cx(fieldCls, 'cursor-text overflow-y-auto break-words whitespace-pre-wrap')}
        >
          {live.before}
          {live.interim && <span className="text-muted italic">{live.interim}</span>}
          {live.after}
          {!live.before && !live.interim && !live.after && <span className="text-faint">{t('Speak now …')}</span>}
        </div>
      ) : (
      <LinkField
        ref={ref}
        value={text}
        mentions={mentions}
        disabled={disabled}
        aria-label={shownPlaceholder}
        placeholder={shownPlaceholder}
        aria-autocomplete="list"
        aria-expanded={slashOpen}
        aria-controls={slashOpen ? slashListId : undefined}
        aria-activedescendant={slashOpen ? `${slashListId}-${Math.min(slashIndex, slashItems.length - 1)}` : undefined}
        onChange={setText}
        onCaret={(at) => (caretRef.current = at)}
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
          // Backspace with the cursor at the very start removes the last pill (like recipients in Mail)
          if (e.key === 'Backspace' && tags.length && ref.current?.selectionStart === 0 && ref.current.selectionEnd === 0) {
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
            // Focus stays in the field so that dictation lands at the cursor position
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

/** List of the project docs and memory documents; selecting one attaches the content as context. */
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

/** Under the "Documents" pill: the fixed doc templates, subtle – creates the doc in the project and opens it. */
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
