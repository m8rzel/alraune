// Native part of the zoom in artifacts and pictures: zooms the WebView inside it at a point (double tap), sharp like a
// pinch. On Android also turns the pages of a PDF into pictures, because the WebView there cannot show PDFs.
import type { ComponentType, ReactNode, Ref } from 'react'
import type { ViewProps } from 'react-native'
import { requireNativeModule, requireNativeView } from 'expo'

export interface WebZoomHandle {
  /** factor: relative to the current zoom; x, y: the point that stays in place, as a share (0…1) of the visible area */
  zoomBy(factor: number, x: number, y: number): Promise<void>
}

interface WebZoomProps extends ViewProps {
  /** Android only: runs in every page before the page's own code. The WebView's own injection comes too late there. */
  startScript?: string
}

export const WebZoomView: ComponentType<WebZoomProps & { ref?: Ref<WebZoomHandle>; children?: ReactNode }> = requireNativeView('AlrauneWebZoom')

interface PdfModule {
  /** Page sizes in points; the file has to be on the device */
  pdfPages(uri: string): Promise<{ width: number; height: number }[]>
  /** One page as JPEG (Base64), `width` pixels wide */
  pdfPage(uri: string, index: number, width: number): Promise<string>
}

/** Android only */
export const pdf = (): PdfModule => requireNativeModule<PdfModule>('AlrauneWebZoom')
