// WebView that zooms on a double tap: its page recognizes the tap (lib/webZoom.ts), the native view around it zooms.
import { useRef, type ComponentRef, type Ref } from 'react'
import { Platform } from 'react-native'
import { WebView, type WebViewProps } from 'react-native-webview'
import { parseZoomMessage, unlockScript } from '@/lib/webZoom'
import { WebZoomView, type WebZoomHandle } from '../../modules/web-zoom'

export interface ZoomWebProps extends Omit<WebViewProps, 'onMessage'> {
  webRef?: Ref<ComponentRef<typeof WebView>>
  /** Every other message of the page, parsed */
  onPageMessage?: (message: unknown) => void
}

export function ZoomWeb({ webRef, onPageMessage, injectedJavaScriptBeforeContentLoaded: before = '', ...props }: ZoomWebProps) {
  const zoom = useRef<WebZoomHandle>(null)
  return (
    <WebZoomView ref={zoom} style={{ flex: 1 }} {...(Platform.OS === 'android' ? { startScript: unlockScript } : {})}>
      <WebView
        {...props}
        ref={webRef}
        injectedJavaScriptBeforeContentLoaded={`${unlockScript}\n${before}`}
        setDisplayZoomControls={false}
        onMessage={(e) => {
          let m: unknown
          try {
            m = JSON.parse(e.nativeEvent.data)
          } catch {
            return
          }
          const z = parseZoomMessage(m)
          // Closed in the meantime: nothing left to zoom
          if (z) void zoom.current?.zoomBy(z.factor, z.x, z.y).catch(() => {})
          else onPageMessage?.(m)
        }}
      />
    </WebZoomView>
  )
}
