// Input field like in the Claude iOS app: on the left a round "+" button (sheet with attachments and more actions),
// on the right a mic (dictation) and a filled round send button (accent, pale when disabled). Uploaded attachments
// sit as chips above the field; on sending, the attachment block is appended. While something runs, send becomes stop.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Alert, Pressable, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowUp, ChevronDown, File as FileIcon, Image as ImageIcon, Lock, Mic, Plus, Square, X } from 'lucide-react-native'
import type { HarnessId } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { errorText } from '@/api/transport'
import { localeTag, t } from '@/i18n'
import { afterSheet } from '@/lib/afterSheet'
import { joinAttachments, ONLY_ATTACHMENTS_TEXT } from '@/lib/attachments'
import { correctTerms, dictationTerms } from '@/lib/dictationTerms'
import { speechModule } from '@/lib/speech'
import { readDraft, saveDraft } from '@/lib/drafts'
import { pickFile, UPLOAD_CANCELLED, uploadFile, type PickSource } from '@/lib/upload'
import { fonts, useTheme } from '@/theme'
import { AutoBadge } from './EngineSheet'
import { BottomSheet, SheetList, type SheetItem } from './Sheet'
import { HarnessBadge, Txt } from './ui'

/** Target for attachments: Mac (transport) and project (null = no project). If `key` changes, attachments are dropped. */
export interface ComposerAttach {
  key: string
  transport: Transport
  projectId: string | null
}

interface PendingFile {
  key: string
  name: string
  image: boolean
  progress: number
  path: string | null
  error: string | null
}

const attachItems = (): SheetItem[] => [
  { id: 'att:camera', label: t('Take photo') },
  { id: 'att:photos', label: t('From Photos') },
  { id: 'att:file', label: t('File') },
]

export function Composer({
  placeholder,
  context,
  attach,
  engine,
  plusTitle,
  plusActions,
  onPlusAction,
  plusExtra,
  onPlus,
  onSend,
  busy,
  onStop,
  lockedText,
  lockedAction,
  inline,
  minLines = 1,
  draftKey,
  insert,
}: {
  placeholder: string
  /** Small line above the field, e.g. "alraune · Mac mini · sonnet". Tapping it also opens the "+" sheet. */
  context?: string | null
  /** Allow attachments (photo, photos, file) and upload them there. */
  attach?: ComposerAttach | null
  /** Harness and model the message goes to, as a button next to "+"; harness null = the Mac decides. */
  engine?: { harness: HarnessId | null; label: string; full: string; onPress: () => void } | null
  plusTitle?: string
  /** More entries in the "+" sheet below the attachments. */
  plusActions?: SheetItem[]
  onPlusAction?: (id: string) => void
  /** Custom content at the end of the "+" sheet (e.g. target choice); `close` closes the sheet. */
  plusExtra?: (close: () => void) => ReactNode
  /** Fallback without its own sheet: "+" only calls this; null = no "+". */
  onPlus?: (() => void) | null
  /** Returns true if it was sent (then the field and attachments are cleared). */
  onSend: (text: string) => Promise<boolean>
  /** Is something running? Then send becomes a stop button (as long as the field is empty). */
  busy?: boolean
  onStop?: () => void
  /** Input locked (e.g. project runs on another Mac). */
  lockedText?: string | null
  lockedAction?: ReactNode
  /** Inside the page content instead of docked at the bottom (home page). */
  inline?: boolean
  minLines?: number
  /** Keep what was typed per chat (survives leaving, restarts and crashes). */
  draftKey?: string | null
  /** Text to put in front of the field, e.g. the quote of a reply; a new seq inserts again and focuses. */
  insert?: { text: string; seq: number } | null
}) {
  const { c, isDark } = useTheme()
  const insets = useSafeAreaInsets()
  const [text, setTextRaw] = useState(() => (draftKey ? readDraft(draftKey) : ''))
  const setText = (next: string) => {
    setTextRaw(next)
    if (draftKey) saveDraft(draftKey, next)
  }
  // Other chat in the same field: take its draft
  const [prevDraftKey, setPrevDraftKey] = useState(draftKey)
  if (prevDraftKey !== draftKey) {
    setPrevDraftKey(draftKey)
    setTextRaw(draftKey ? readDraft(draftKey) : '')
  }
  // Reply: quote in front of what is already there
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const [insertSeq, setInsertSeq] = useState(insert?.seq ?? 0)
  if (insert && insert.seq !== insertSeq) {
    setInsertSeq(insert.seq)
    const next = insert.text + text
    setTextRaw(next)
    if (draftKey) saveDraft(draftKey, next)
  }
  useEffect(() => {
    if (insertSeq) afterSheet(() => input.current?.focus())
  }, [insertSeq])
  const [sending, setSending] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [files, setFiles] = useState<PendingFile[]>([])
  const cancelled = useRef(new Set<string>())
  const fileSeq = useRef(0)

  // Different target (Mac/project): uploaded attachments belong to the old target and are dropped
  const attachKey = attach?.key ?? null
  const [prevAttachKey, setPrevAttachKey] = useState(attachKey)
  if (prevAttachKey !== attachKey) {
    setPrevAttachKey(attachKey)
    setFiles([])
  }
  // Abort running uploads at the old target (target change) or when leaving, so the Mac keeps no leftovers
  const inflight = useRef(new Set<string>())
  useEffect(() => {
    const running = inflight.current
    const stop = cancelled.current
    return () => {
      for (const key of running) stop.add(key)
    }
  }, [attachKey])

  const dictation = useDictation(text, setText)

  const ready = files.filter((f) => f.path)
  const uploading = files.some((f) => !f.path && !f.error)
  const hasContent = !!text.trim() || ready.length > 0
  const showStop = !!busy && !!onStop && !hasContent && !uploading
  const canSend = hasContent && !sending && !uploading

  const send = async () => {
    if (!canSend) return
    dictation.cancel()
    const body = joinAttachments(
      text.trim() || ONLY_ATTACHMENTS_TEXT,
      ready.map((f) => ({ kind: f.image ? 'image' : 'file', path: f.path ?? '', name: f.name }))
    )
    setSending(true)
    const ok = await onSend(body)
    setSending(false)
    if (ok) {
      setTextRaw('')
      if (draftKey) saveDraft(draftKey, '', true)
      setFiles([])
    }
  }

  const patchFile = (key: string, p: Partial<PendingFile>) => setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...p } : f)))

  const addFile = async (source: PickSource) => {
    if (!attach) return
    const target = attach
    let picked
    try {
      picked = await pickFile(source)
    } catch (err) {
      Alert.alert(t('Attachment'), errorText(err))
      return
    }
    if (!picked) return
    fileSeq.current += 1
    const key = `f${fileSeq.current}`
    setFiles((prev) => [...prev, { key, name: picked.name, image: picked.image, progress: 0, path: null, error: null }])
    inflight.current.add(key)
    try {
      const done = await uploadFile(target.transport, picked, target.projectId, (p) => patchFile(key, { progress: p }), () => cancelled.current.has(key))
      patchFile(key, { path: done.path, name: done.name, progress: 1 })
    } catch (err) {
      if (errorText(err) !== UPLOAD_CANCELLED) patchFile(key, { error: errorText(err) })
    } finally {
      inflight.current.delete(key)
      cancelled.current.delete(key)
    }
  }

  const removeFile = (key: string) => {
    // If the upload is still running, uploadFile aborts before the next chunk and frees the space on the Mac
    cancelled.current.add(key)
    setFiles((prev) => prev.filter((f) => f.key !== key))
  }

  const ownSheet = !!attach || !!plusActions?.length || !!plusExtra
  const plus = ownSheet
    ? () => setSheet(true)
    : (onPlus ?? (() => Alert.alert(t('Attachments'), t('Attachments work in a project or thread – pick a target above.'))))

  const box = (
    <View
      style={{
        borderWidth: 1,
        borderColor: c.line2,
        borderRadius: 26,
        backgroundColor: c.pop,
        paddingHorizontal: 8,
        paddingTop: 8,
        paddingBottom: 8,
        shadowColor: c.shadowColor,
        shadowOpacity: isDark ? 0.45 : 0.07,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 6 },
      }}
    >
      {lockedText ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingVertical: 6 }}>
          <Lock size={16} color={c.muted} strokeWidth={1.8} />
          <Txt size={14} color={c.muted} style={{ flex: 1 }}>
            {lockedText}
          </Txt>
          {lockedAction}
        </View>
      ) : (
        <>
          {files.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 4, paddingBottom: 6 }}>
              {files.map((f) => (
                <FileChip key={f.key} file={f} onRemove={() => removeFile(f.key)} />
              ))}
            </View>
          ) : null}
          <TextInput
            ref={input}
            value={text}
            onChangeText={setText}
            placeholder={dictation.recording ? t('Listening …') : placeholder}
            placeholderTextColor={c.muted}
            multiline
            accessibilityLabel={placeholder}
            style={{ fontFamily: fonts.regular, fontSize: 16, lineHeight: 22, color: c.ink, minHeight: 22 * minLines + 10, maxHeight: 160, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}
          />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {onPlus === null ? null : (
              <RoundButton label={t('Add')} onPress={plus} bordered>
                <Plus size={20} color={c.text2} strokeWidth={1.9} />
              </RoundButton>
            )}
            {engine ? <EngineButton {...engine} /> : null}
            <View style={{ flex: 1 }} />
            <MicButton recording={dictation.recording} level={dictation.level} onPress={() => void dictation.toggle()} />
            <Pressable
              onPress={showStop ? onStop : () => void send()}
              disabled={!showStop && !canSend}
              accessibilityRole="button"
              accessibilityLabel={showStop ? t('Stop run') : uploading ? t('Send, waiting for attachments') : t('Send')}
              accessibilityState={{ disabled: !showStop && !canSend }}
              hitSlop={4}
              style={({ pressed }) => ({
                width: 36,
                height: 36,
                borderRadius: 18,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: showStop ? c.ink : canSend ? c.accent : c.accentSoft,
                opacity: pressed ? 0.8 : 1,
              })}
            >
              {showStop ? <Square size={13} color={c.bg} fill={c.bg} strokeWidth={1.8} /> : <ArrowUp size={19} color={canSend ? '#ffffff' : c.link} strokeWidth={2.2} />}
            </Pressable>
          </View>
        </>
      )}
    </View>
  )

  const contextLine =
    context && !lockedText ? (
      <Pressable onPress={plus} accessibilityRole="button" accessibilityLabel={t('Selection: {context}', { context })} style={{ alignSelf: 'center', paddingHorizontal: 10, paddingBottom: 6 }}>
        <Txt size={12} color={c.muted} lines={1} style={{ textAlign: 'center' }}>
          {context}
        </Txt>
      </Pressable>
    ) : null

  const closeSheet = () => setSheet(false)
  const plusSheet = ownSheet ? (
    <BottomSheet visible={sheet} onClose={closeSheet} title={plusTitle}>
      {attach ? (
        <SheetList
          items={attachItems()}
          onSelect={(id) => {
            closeSheet()
            const source = id.slice(4) as PickSource
            afterSheet(() => void addFile(source))
          }}
        />
      ) : null}
      {plusActions?.length ? (
        <>
          {attach ? <View style={{ height: 1, backgroundColor: c.line, marginHorizontal: 12, marginVertical: 6 }} /> : null}
          <SheetList
            items={plusActions}
            onSelect={(id) => {
              closeSheet()
              onPlusAction?.(id)
            }}
          />
        </>
      ) : null}
      {plusExtra ? plusExtra(closeSheet) : null}
    </BottomSheet>
  ) : null

  if (inline)
    return (
      <View>
        {contextLine}
        {box}
        {plusSheet}
      </View>
    )
  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: Math.max(insets.bottom, 12) + 2, backgroundColor: c.bg }}>
      {contextLine}
      {box}
      {plusSheet}
    </View>
  )
}

function EngineButton({ harness, label, full, onPress }: { harness: HarnessId | null; label: string; full: string; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t('Harness and model: {label}', { label: full })}
      hitSlop={4}
      style={({ pressed }) => ({ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 7, height: 36, paddingLeft: 8, paddingRight: 8, borderRadius: 18, backgroundColor: pressed ? c.hover : 'transparent' })}
    >
      {harness ? <HarnessBadge harness={harness} size={20} /> : <AutoBadge size={20} />}
      <Txt size={13.5} weight="medium" color={c.text2} lines={1} style={{ flexShrink: 1 }}>
        {label}
      </Txt>
      <ChevronDown size={14} color={c.muted} strokeWidth={1.9} />
    </Pressable>
  )
}

/** Chip above the field: icon, name, progress or error, X to remove. */
function FileChip({ file, onRemove }: { file: PendingFile; onRemove: () => void }) {
  const { c } = useTheme()
  const Icon = file.image ? ImageIcon : FileIcon
  const loading = !file.path && !file.error
  return (
    <View style={{ maxWidth: '100%', minWidth: 120, borderRadius: 14, borderWidth: 1, borderColor: file.error ? c.danger : c.line, backgroundColor: c.raised, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 10, paddingRight: 4, paddingVertical: 6 }}>
        <Icon size={15} color={file.error ? c.danger : c.muted} strokeWidth={1.8} />
        <View style={{ flexShrink: 1, maxWidth: 190 }}>
          <Txt size={13} weight="medium" lines={1}>
            {file.name}
          </Txt>
          {loading ? (
            <Txt size={11.5} color={c.muted}>{t('Uploading … {percent} %', { percent: Math.round(file.progress * 100) })}</Txt>
          ) : file.error ? (
            <Txt size={11.5} color={c.danger} lines={1}>
              {file.error}
            </Txt>
          ) : null}
        </View>
        <Pressable onPress={onRemove} accessibilityRole="button" accessibilityLabel={t('Remove {name}', { name: file.name })} hitSlop={8} style={({ pressed }) => ({ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? c.hover : 'transparent' })}>
          <X size={14} color={c.muted} strokeWidth={2} />
        </Pressable>
      </View>
      {loading ? (
        <View style={{ height: 2, backgroundColor: c.line }}>
          <View style={{ height: 2, width: `${Math.max(4, file.progress * 100)}%`, backgroundColor: c.accent }} />
        </View>
      ) : null}
    </View>
  )
}

/** Mic button; during dictation tinted with the accent, with a ring that grows with the level. */
function MicButton({ recording, level, onPress }: { recording: boolean; level: number; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <View style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
      {recording ? (
        <View
          pointerEvents="none"
          style={{ position: 'absolute', width: 36, height: 36, borderRadius: 18, backgroundColor: c.accent, opacity: 0.16 + level * 0.3, transform: [{ scale: 1 + level * 0.45 }] }}
        />
      ) : null}
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={recording ? t('Stop dictation') : t('Dictate')}
        accessibilityState={{ selected: recording }}
        hitSlop={4}
        style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: recording ? c.accentSoft : pressed ? c.hover : 'transparent' })}
      >
        <Mic size={20} color={recording ? c.link : c.text2} strokeWidth={recording ? 2.1 : 1.8} />
      </Pressable>
    </View>
  )
}

/** Dictation in German: interim results go straight into the field, tapping again ends it. */
function useDictation(text: string, setText: (s: string) => void) {
  const [recording, setRecording] = useState(false)
  const [level, setLevel] = useState(0)
  const subs = useRef<{ remove: () => void }[]>([])
  const base = useRef('')

  const unsubscribe = () => {
    subs.current.forEach((s) => s.remove())
    subs.current = []
  }

  useEffect(
    () => () => {
      subs.current.forEach((s) => s.remove())
      subs.current = []
      speechModule()?.abort()
    },
    []
  )

  const join = (a: string, b: string) => (a.trim() && b.trim() ? `${a.replace(/\s+$/, '')} ${b.trim()}` : `${a}${b.trim()}`)

  const toggle = async () => {
    const mod = speechModule()
    if (!mod) {
      Alert.alert(t('Dictate'), t('Expo Go has no speech recognition. It works in the installed Alraune app – until then, use the microphone on the iPhone keyboard.'))
      return
    }
    if (recording) {
      mod.stop()
      return
    }
    try {
      const perm = await mod.requestPermissionsAsync()
      if (!perm.granted) {
        Alert.alert(t('Dictation not allowed'), t('Allow Alraune to use the microphone and speech recognition in iOS Settings.'))
        return
      }
      if (!mod.isRecognitionAvailable()) {
        Alert.alert(t('Dictate'), t('Speech recognition is not available on this iPhone right now.'))
        return
      }
      base.current = text
      unsubscribe()
      subs.current = [
        mod.addListener('result', (e) => {
          const heard = correctTerms(e.results[0]?.transcript ?? '')
          const next = join(base.current, heard)
          setText(next)
          // After a final result recognition starts over – keep the text so far
          if (e.isFinal) base.current = next
        }),
        mod.addListener('volumechange', (e) => setLevel(Math.max(0, Math.min(1, e.value / 10)))),
        mod.addListener('error', (e) => {
          if (e.error !== 'aborted' && e.error !== 'no-speech') Alert.alert(t('Dictate'), e.message || t('Speech recognition stopped.'))
        }),
        mod.addListener('end', () => {
          setRecording(false)
          setLevel(0)
          unsubscribe()
        }),
      ]
      setRecording(true)
      mod.start({ lang: localeTag(), interimResults: true, continuous: true, addsPunctuation: true, contextualStrings: dictationTerms().slice(0, 100), volumeChangeEventOptions: { enabled: true, intervalMillis: 120 } })
    } catch (err) {
      unsubscribe()
      setRecording(false)
      setLevel(0)
      Alert.alert(t('Dictate'), errorText(err))
    }
  }

  /** On sending: end dictation without a further result, so the cleared field stays empty. */
  const cancel = () => {
    if (!recording) return
    unsubscribe()
    setRecording(false)
    setLevel(0)
    speechModule()?.abort()
  }

  return { recording, level, toggle, cancel }
}

function RoundButton({ children, label, onPress, bordered }: { children: ReactNode; label: string; onPress: () => void; bordered?: boolean }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      style={({ pressed }) => ({
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: bordered ? 1 : 0,
        borderColor: c.line2,
        backgroundColor: pressed ? c.hover : 'transparent',
      })}
    >
      {children}
    </Pressable>
  )
}
