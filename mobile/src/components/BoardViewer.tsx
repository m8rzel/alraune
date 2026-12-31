// One board of a design, large and on its own (like tapping a screen in Claude): fitted to the screen, zoom with two
// fingers or a double tap, swipe or use the arrows for the next one (page: lib/boardDeck.ts). Loads only addresses of
// the same preview.
import { useRef, useState, type ComponentRef } from 'react'
import { ActivityIndicator, Modal, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { WebView } from 'react-native-webview'
import { ChevronLeft, ChevronRight, X } from 'lucide-react-native'
import { FloatButton } from '@/components/Screen'
import { Button, Txt } from '@/components/ui'
import { ZoomWeb } from '@/components/ZoomWeb'
import { deckGoScript, deckPage, parseDeckMessage, type DeckArea } from '@/lib/boardDeck'
import type { Board } from '@/lib/designBoards'
import { useTheme } from '@/theme'
import { t } from '@/i18n'

interface BoardViewerProps {
  boards: Board[]
  index: number | null
  prefix: string
  onIndex: (i: number) => void
  onClose: () => void
  /** Preview expired or failed: close and fetch a fresh preview address */
  onReload: () => void
}

export function BoardViewer({ index, ...props }: BoardViewerProps) {
  return (
    <Modal visible={index !== null && !!props.boards[index]} animationType="slide" presentationStyle="fullScreen" onRequestClose={props.onClose}>
      {index !== null && props.boards[index] ? <Deck index={index} {...props} /> : null}
    </Modal>
  )
}

function Deck({ boards, index, prefix, onIndex, onClose, onReload }: BoardViewerProps & { index: number }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const web = useRef<ComponentRef<typeof WebView>>(null)
  const [area, setArea] = useState<DeckArea | null>(null)
  // The page keeps track of the board itself: a new page only when it opens
  const [first] = useState(index)
  const [colors] = useState({ bg: c.bg, line: c.line })
  const [states, setStates] = useState<Record<number, 'loaded' | 'failed'>>({})
  const [error, setError] = useState<string | null>(null)
  const failed = error ?? (states[index] === 'failed' ? t('The preview could not be loaded.') : null)
  const go = (i: number) => web.current?.injectJavaScript(deckGoScript(i))

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top + 4, paddingBottom: insets.bottom + 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 50 }}>
        <FloatButton icon={<X size={20} color={c.ink} strokeWidth={1.9} />} label={t('Close')} onPress={onClose} />
        <View style={{ flex: 1, minWidth: 0, alignItems: 'center' }}>
          <Txt size={15} weight="semibold" lines={1}>
            {boards[index].title || t('Board')}
          </Txt>
          <Txt size={12} color={c.muted}>
            {t('{index} of {count}', { index: index + 1, count: boards.length })}
          </Txt>
        </View>
        <View style={{ width: 42 }} />
      </View>

      <View style={{ flex: 1 }} onLayout={(e) => !area && setArea({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
        {area ? (
          <ZoomWeb
            webRef={web}
            source={{ html: deckPage(boards, first, prefix, area, colors), baseUrl: prefix }}
            originWhitelist={['*']}
            javaScriptCanOpenWindowsAutomatically={false}
            allowsLinkPreview={false}
            setSupportMultipleWindows={false}
            bounces={false}
            showsHorizontalScrollIndicator={false}
            showsVerticalScrollIndicator={false}
            style={{ flex: 1, backgroundColor: c.bg }}
            onPageMessage={(m) => {
              const d = parseDeckMessage(m, boards.length)
              if (d?.type === 'index') onIndex(d.index)
              else if (d) setStates((s) => ({ ...s, [d.index]: d.type as 'loaded' | 'failed' }))
            }}
            onError={(e) => setError(e.nativeEvent.description || t('The preview could not be loaded.'))}
            onShouldStartLoadWithRequest={(req) => req.url.startsWith(prefix) || (!req.isTopFrame && /^about:(blank|srcdoc)$/.test(req.url))}
          />
        ) : null}
        {failed ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 20, backgroundColor: c.raised }}>
            <Txt size={13.5} color={c.muted} style={{ textAlign: 'center' }}>
              {failed}
            </Txt>
            <Button title={t('Reload preview')} variant="sec" height={38} onPress={onReload} />
          </View>
        ) : states[index] !== 'loaded' ? (
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
            <ActivityIndicator color="#888" />
          </View>
        ) : null}
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 28, paddingTop: 8 }}>
        <NavButton label={t('Previous board')} disabled={index === 0} onPress={() => go(index - 1)} icon={<ChevronLeft size={22} color={c.ink} strokeWidth={1.9} />} />
        <NavButton label={t('Next board')} disabled={index >= boards.length - 1} onPress={() => go(index + 1)} icon={<ChevronRight size={22} color={c.ink} strokeWidth={1.9} />} />
      </View>
    </View>
  )
}

function NavButton({ label, icon, disabled, onPress }: { label: string; icon: React.ReactNode; disabled: boolean; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={6}
      style={({ pressed }) => ({ width: 52, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: c.raised2, opacity: disabled ? 0.35 : pressed ? 0.6 : 1 })}
    >
      {icon}
    </Pressable>
  )
}
