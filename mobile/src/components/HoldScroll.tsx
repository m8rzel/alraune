// Sideways scrolling (tables, code) inside a message that reacts to a long press.
// iOS never scrolls a ScrollView while a view around it holds the touch, and the message's Pressable does exactly that
// (_shouldDisableScrollInteraction in RCTScrollViewComponentView.mm). So the content takes the touch itself and passes
// the long press on to the message.
import { createContext, useContext, type ReactNode } from 'react'
import { Pressable, ScrollView, type StyleProp, type ViewStyle } from 'react-native'

export const HOLD_DELAY = 320

/** Opens the menu of the surrounding message; null outside of a message with a menu. */
export const HoldContext = createContext<(() => void) | null>(null)

export function HoldScroll({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const hold = useContext(HoldContext)
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <Pressable accessible={false} delayLongPress={HOLD_DELAY} onLongPress={hold ?? undefined} style={style}>
        {children}
      </Pressable>
    </ScrollView>
  )
}
