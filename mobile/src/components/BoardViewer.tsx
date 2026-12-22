// One board of a design, large and on its own (like tapping a screen in Claude): fitted to the screen,
// pinch to zoom and drag, back and forth between the boards. Loads only addresses of the same preview.
import { useState } from 'react'
import { ActivityIndicator, Modal, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import { ChevronLeft, ChevronRight, X } from 'lucide-react-native'
import { FloatButton } from '@/components/Screen'
import { Button, Txt } from '@/components/ui'
import { boardViewportScript, type Board } from '@/lib/designBoards'
import { useTheme } from '@/theme'
import { t } from '@/i18n'

export function BoardViewer({
  boards,
  index,
  prefix,
  onIndex,
  onClose,
  onReload,
}: {
  boards: Board[]
  index: number | null
  prefix: string
  onIndex: (i: number) => void
  onClose: () => void
  /** Preview expired or failed: close and fetch a fresh preview address */
  onReload: () => void
}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const [area, setArea] = useState<{ w: number; h: number } | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState<string | null>(null)
  const b = index === null ? null : boards[index]
  const fit = b && area ? Math.min(area.w / b.width, area.h / b.height) : 0
  const close = () => {
    setFailed(null)
    setLoading(true)
    onClose()
  }
  const go = (i: number) => {
    if (i < 0 || i >= boards.length || i === index) return
    setLoading(true)
    setFailed(null)
    onIndex(i)
  }

  return (
    <Modal visible={!!b} animationType="slide" presentationStyle="fullScreen" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top + 4, paddingBottom: insets.bottom + 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 50 }}>
          <FloatButton icon={<X size={20} color={c.ink} strokeWidth={1.9} />} label={t('Close')} onPress={close} />
          <View style={{ flex: 1, minWidth: 0, alignItems: 'center' }}>
            <Txt size={15} weight="semibold" lines={1}>
              {b?.title || t('Board')}
            </Txt>
            <Txt size={12} color={c.muted}>
              {t('{index} of {count}', { index: (index ?? 0) + 1, count: boards.length })}
            </Txt>
          </View>
          <View style={{ width: 42 }} />
        </View>

        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 12 }} onLayout={(e) => setArea({ w: e.nativeEvent.layout.width - 24, h: e.nativeEvent.layout.height - 24 })}>
          {b && fit > 0 ? (
            <View style={{ width: b.width * fit, height: b.height * fit, borderRadius: 18, overflow: 'hidden', borderWidth: 1, borderColor: c.line, backgroundColor: '#fff' }}>
              <WebView
                key={b.src}
                source={{ uri: prefix + b.src }}
                injectedJavaScriptBeforeContentLoaded={boardViewportScript(b.width)}
                originWhitelist={['*']}
                javaScriptCanOpenWindowsAutomatically={false}
                allowsLinkPreview={false}
                setSupportMultipleWindows={false}
                bounces={false}
                style={{ flex: 1, backgroundColor: '#fff' }}
                onLoadEnd={() => setLoading(false)}
                onLoadProgress={(e) => e.nativeEvent.progress >= 1 && setLoading(false)}
                onError={(e) => setFailed(e.nativeEvent.description || t('The preview could not be loaded.'))}
                onHttpError={(e) => e.nativeEvent.statusCode >= 400 && setFailed(t('The Mac responds with {status}.', { status: e.nativeEvent.statusCode }))}
                onShouldStartLoadWithRequest={(req) => {
                  if (!req.url.startsWith(prefix)) return false
                  // Prototype links between boards ("boards/x.html", relative to the artifact, so from a board
                  // they point to boards/boards/x.html) switch the board
                  const name = /^(?:boards\/){1,2}([A-Za-z0-9._-]+\.html)(?:[?#].*)?$/.exec(req.url.slice(prefix.length))?.[1]
                  const target = name ? boards.findIndex((x) => x.src === `boards/${name}`) : -1
                  if (target >= 0 && target !== index) {
                    go(target)
                    return false
                  }
                  return true
                }}
              />
              {failed ? (
                <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 20, backgroundColor: c.raised }}>
                  <Txt size={13.5} color={c.muted} style={{ textAlign: 'center' }}>
                    {failed}
                  </Txt>
                  <Button title={t('Reload preview')} variant="sec" height={38} onPress={() => {
                      setFailed(null)
                      setLoading(true)
                      onReload()
                    }} />
                </View>
              ) : loading ? (
                <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
                  <ActivityIndicator color="#888" />
                </View>
              ) : null}
            </View>
          ) : null}
        </View>

        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 28 }}>
          <NavButton label={t('Previous board')} disabled={!index} onPress={() => go((index ?? 0) - 1)} icon={<ChevronLeft size={22} color={c.ink} strokeWidth={1.9} />} />
          <NavButton label={t('Next board')} disabled={index === null || index >= boards.length - 1} onPress={() => go((index ?? 0) + 1)} icon={<ChevronRight size={22} color={c.ink} strokeWidth={1.9} />} />
        </View>
      </View>
    </Modal>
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
