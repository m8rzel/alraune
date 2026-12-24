// Long press on a message like in the Claude iOS app: the chat dims, a menu appears at the message with delete
// (own messages), select text, copy, reply and a row of reactions; "+" opens more emojis. The actions are the
// same as on the Mac (messages.react / messages.delete / messages.edit); the Mac checks role and locks again.
import { useState } from 'react'
import { Alert, Modal, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import { Copy, CornerUpLeft, Pencil, Plus, TextSelect, Trash2, X } from 'lucide-react-native'
import type { Message } from '@/api/contract'
import { fonts, useTheme } from '@/theme'
import { Txt } from './ui'
import { afterSheet } from '@/lib/afterSheet'
import { t } from '@/i18n'

export const QUICK_REACTIONS = ['👍', '❤️', '⚠️', '🎉', '👀']
/** The same choice as on the Mac (MessageActions.tsx), without the search keywords. */
const MORE_REACTIONS = ['👎', '😂', '🤔', '🙏', '🔥', '✅', '❌', '💡', '🚀', '👏', '💪', '😊', '😅', '😍', '😮', '😢', '😡', '🙈', '🤯', '😴', '🙌', '🤝', '👌', '✨', '⭐', '💯', '📌', '📝', '🐛', '🔧', '⏳', '🎯', '🧠', '☕', '🍀']

export interface MenuTarget {
  message: Message
  /** Plain text of the message (copy, select, quote). */
  text: string
  /** Position of the message on the screen, for placing the menu. */
  y: number
  height: number
  own: boolean
}

export function MessageMenu({
  target,
  onClose,
  onReact,
  onReply,
  onDelete,
  onEdit,
  mine,
}: {
  target: MenuTarget | null
  onClose: () => void
  onReact?: (m: Message, emoji: string) => void
  onReply?: (text: string) => void
  onDelete?: (m: Message) => void
  onEdit?: (m: Message, text: string) => void
  /** Reactions of the user on this message (marked in the row). */
  mine: string[]
}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { height: screenH } = useWindowDimensions()
  const [more, setMore] = useState(false)
  const [select, setSelect] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  if (!target && (more || select || editing !== null)) {
    setMore(false)
    setSelect(false)
    setEditing(null)
  }
  const m = target?.message
  const streaming = m?.meta?.streaming === true
  const canDelete = !!onDelete && !!target?.own && !streaming
  // Messages with an order block ([Auftrag: …]) stay as they are: the Mac would put the block in front again
  const canEdit = !!onEdit && !!target?.own && !streaming && m?.kind === 'text' && !m.content.startsWith('[Auftrag: ')

  const close = () => {
    setMore(false)
    setSelect(false)
    setEditing(null)
    onClose()
  }
  const copy = () => {
    if (!target) return
    void Clipboard.setStringAsync(target.text)
    close()
  }
  const del = () => {
    if (!m || !onDelete) return
    close()
    // iOS shows one modal at a time: the alert only after the menu has gone
    afterSheet(() => Alert.alert(t('Delete message?'), t('It disappears on the Mac and on all devices.'), [
      { text: t('Cancel'), style: 'cancel' },
      { text: t('Delete'), style: 'destructive', onPress: () => onDelete(m) },
    ]))
  }

  // Menu below the message if there is room, otherwise above it; always inside the screen
  const MENU_H = more ? 360 : 300
  const below = target ? target.y + target.height + 10 : 0
  const top = target ? Math.max(insets.top + 8, Math.min(below + MENU_H < screenH - insets.bottom ? below : target.y - MENU_H - 10, screenH - insets.bottom - MENU_H - 8)) : 0

  const row = (icon: React.ReactNode, label: string, onPress: () => void, danger = false) => (
    <Pressable key={label} onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingHorizontal: 18, backgroundColor: pressed ? c.hover : 'transparent' })}>
      {icon}
      <Txt size={17} color={danger ? c.danger : c.ink}>
        {label}
      </Txt>
    </Pressable>
  )

  return (
    <Modal visible={!!target} transparent animationType="fade" onRequestClose={close}>
      {/* The background lies beside the panels, not around them: inside a Pressable, Android does not let you select text */}
      <View style={{ flex: 1 }}>
        <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.55)' }} onPress={close} accessibilityRole="button" accessibilityLabel={t('Close')} />
        {target && !select && editing === null ? (
          <Pressable onPress={() => {}} style={{ position: 'absolute', top, left: 40, right: 40, borderRadius: 26, backgroundColor: c.pop, borderWidth: 1, borderColor: c.line, overflow: 'hidden', paddingVertical: 6 }}>
            {canDelete ? (
              <>
                {row(<Trash2 size={21} color={c.danger} strokeWidth={1.8} />, t('Delete message'), del, true)}
                <View style={{ height: 1, backgroundColor: c.line, marginHorizontal: 18, marginVertical: 4 }} />
              </>
            ) : null}
            {row(<TextSelect size={21} color={c.ink} strokeWidth={1.8} />, t('Select text'), () => setSelect(true))}
            {row(<Copy size={21} color={c.ink} strokeWidth={1.8} />, t('Copy'), copy)}
            {onReply && m?.kind !== 'tool_use' ? row(<CornerUpLeft size={21} color={c.ink} strokeWidth={1.8} />, t('Reply'), () => {
              onReply(target.text)
              close()
            }) : null}
            {canEdit ? row(<Pencil size={21} color={c.ink} strokeWidth={1.8} />, t('Edit'), () => setEditing(target.text)) : null}
            {onReact && m ? (
              <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingTop: 10, paddingBottom: 6 }}>
                  {QUICK_REACTIONS.map((e) => (
                    <Emoji key={e} emoji={e} on={target ? mine.includes(e) : false} onPress={() => { onReact(m, e); close() }} />
                  ))}
                  <Pressable onPress={() => setMore(!more)} accessibilityRole="button" accessibilityLabel={t('More reactions')} hitSlop={6} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                    {more ? <X size={24} color={c.ink} strokeWidth={1.8} /> : <Plus size={26} color={c.ink} strokeWidth={1.8} />}
                  </Pressable>
                </View>
                {more ? (
                  <ScrollView style={{ maxHeight: 120 }} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 10, paddingBottom: 8 }}>
                    {MORE_REACTIONS.map((e) => (
                      <Emoji key={e} emoji={e} small on={mine.includes(e)} onPress={() => { onReact(m, e); close() }} />
                    ))}
                  </ScrollView>
                ) : null}
              </>
            ) : null}
          </Pressable>
        ) : null}

        {target && select ? (
          <View style={{ position: 'absolute', top: insets.top + 40, bottom: insets.bottom + 40, left: 16, right: 16, borderRadius: 24, backgroundColor: c.pop, padding: 16, gap: 10 }}>
            <Txt size={13} color={c.muted}>{t('Select the part you need, then copy it.')}</Txt>
            {Platform.OS === 'android' ? (
              <ScrollView style={{ flex: 1 }}>
                <Text selectable style={{ fontFamily: fonts.regular, fontSize: 16, lineHeight: 23, color: c.ink }}>
                  {target.text}
                </Text>
              </ScrollView>
            ) : (
              <TextInput
                value={target.text}
                editable={false}
                multiline
                scrollEnabled
                // iOS allows selecting in a read-only field
                style={{ flex: 1, fontFamily: fonts.regular, fontSize: 16, lineHeight: 23, color: c.ink, textAlignVertical: 'top' }}
              />
            )}
            <Pressable onPress={close} accessibilityRole="button" style={{ alignSelf: 'flex-end', paddingVertical: 8, paddingHorizontal: 16, borderRadius: 18, backgroundColor: c.raised2 }}>
              <Txt size={15}>{t('Done')}</Txt>
            </Pressable>
          </View>
        ) : null}

        {target && editing !== null && m ? (
          <Pressable onPress={() => {}} style={{ position: 'absolute', top: insets.top + 60, left: 16, right: 16, borderRadius: 24, backgroundColor: c.pop, padding: 16, gap: 12 }}>
            <Txt size={15} weight="semibold">{t('Edit message')}</Txt>
            <TextInput
              value={editing}
              onChangeText={setEditing}
              multiline
              autoFocus
              accessibilityLabel={t('Edit message')}
              style={{ maxHeight: 260, minHeight: 80, fontFamily: fonts.regular, fontSize: 16, lineHeight: 22, color: c.ink, padding: 10, borderRadius: 14, backgroundColor: c.raised2, textAlignVertical: 'top' }}
            />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
              <Pressable onPress={close} accessibilityRole="button" style={{ paddingVertical: 8, paddingHorizontal: 16, borderRadius: 18, backgroundColor: c.raised2 }}>
                <Txt size={15}>{t('Cancel')}</Txt>
              </Pressable>
              <Pressable
                disabled={!editing.trim()}
                onPress={() => {
                  const next = editing
                  close()
                  if (next.trim() && next !== target.text) onEdit?.(m, next)
                }}
                accessibilityRole="button"
                style={{ paddingVertical: 8, paddingHorizontal: 16, borderRadius: 18, backgroundColor: c.accent, opacity: editing.trim() ? 1 : 0.4 }}
              >
                <Txt size={15} color="#fff">{t('Save')}</Txt>
              </Pressable>
            </View>
          </Pressable>
        ) : null}
      </View>
    </Modal>
  )
}

function Emoji({ emoji, on, onPress, small }: { emoji: string; on: boolean; onPress: () => void; small?: boolean }) {
  const { c } = useTheme()
  const size = small ? 40 : 44
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={on ? t('Remove reaction {emoji}', { emoji }) : t('React with {emoji}', { emoji })}
      accessibilityState={{ selected: on }}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.accentSoft : pressed ? c.hover : 'transparent' })}
    >
      <Txt size={small ? 24 : 29}>{emoji}</Txt>
    </Pressable>
  )
}
