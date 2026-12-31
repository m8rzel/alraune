// A PDF on Android, whose WebView cannot show one: the pages as pictures below each other, drawn finer than the screen so
// they stay sharp when zoomed. Only the pages in sight and their neighbors are kept in memory.
import { useRef, type ComponentRef } from 'react'
import type { WebView } from 'react-native-webview'
import { pdf } from '../../modules/web-zoom'
import { ZoomWeb } from './ZoomWeb'
import { parsePdfMessage, pdfPageScript, pdfViewer, type PdfPageSize } from '@/lib/pdfPage'

/** About 300 dpi for a letter-size page */
const PAGE_PIXELS = 2600

export function PdfPages({ file, pages, bg, top, bottom }: { file: string; pages: PdfPageSize[]; bg: string; top: number; bottom: number }) {
  const web = useRef<ComponentRef<typeof WebView>>(null)
  return (
    <ZoomWeb
      webRef={web}
      source={{ html: pdfViewer(pages, { bg, top, bottom }) }}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={(req) => req.url === 'about:blank'}
      style={{ flex: 1, backgroundColor: bg }}
      onPageMessage={(m) => {
        const index = parsePdfMessage(m, pages.length)
        if (index === null) return
        void pdf()
          .pdfPage(file, index, PAGE_PIXELS)
          .then(
            (data) => web.current?.injectJavaScript(pdfPageScript(index, data)),
            () => web.current?.injectJavaScript(pdfPageScript(index, null))
          )
      }}
    />
  )
}
