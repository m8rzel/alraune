// PDF artifacts on Android: the WebView would only offer a download, so the file comes to the phone and PdfPages draws it.
import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { fetch } from 'expo/fetch'
import { cacheDirectory, deleteAsync, downloadAsync, makeDirectoryAsync } from 'expo-file-system/legacy'
import { pdf } from '../../modules/web-zoom'
import type { PdfPageSize } from './pdfPage'

export interface LocalPdf {
  file: string
  pages: PdfPageSize[]
}

/** Only the PDF on screen is kept */
const DIR = `${cacheDirectory}artifact-pdf/`

const isPdf = (type: string | null | undefined) => !!type?.toLowerCase().startsWith('application/pdf')

/** Any file can be an artifact: ask for the type first instead of loading a large archive for nothing */
async function announcesPdf(uri: string): Promise<boolean> {
  const ctrl = new AbortController()
  // A Mac that accepts the connection but never answers must not leave the page loading forever
  const timer = setTimeout(() => ctrl.abort(), 15_000)
  try {
    const res = await fetch(uri, { signal: ctrl.signal })
    return res.ok && isPdf(res.headers.get('content-type'))
  } finally {
    clearTimeout(timer)
    ctrl.abort()
  }
}

async function load(uri: string): Promise<LocalPdf | null> {
  if (!(await announcesPdf(uri))) return null
  await deleteAsync(DIR, { idempotent: true })
  await makeDirectoryAsync(DIR, { intermediates: true })
  // A name of its own: a download of the artifact closed just before may still be writing
  const res = await downloadAsync(uri, `${DIR}${Date.now()}.pdf`)
  if (res.status !== 200) return null
  const pages = await pdf().pdfPages(res.uri)
  return pages.length ? { file: res.uri, pages } : null
}

/** null: not a PDF (or not Android, or it cannot be read), the WebView shows the file. */
export function useAndroidPdf(uri: string | null, attempt: number): LocalPdf | 'loading' | null {
  const key = Platform.OS === 'android' && uri ? `${attempt}:${uri}` : null
  const [loaded, setLoaded] = useState<{ key: string; pdf: LocalPdf | null } | null>(null)
  useEffect(() => {
    if (!key || !uri) return
    let alive = true
    load(uri).then(
      (p) => alive && setLoaded({ key, pdf: p }),
      () => alive && setLoaded({ key, pdf: null })
    )
    return () => {
      alive = false
    }
  }, [key, uri])
  if (!key) return null
  return loaded?.key === key ? loaded.pdf : 'loading'
}
