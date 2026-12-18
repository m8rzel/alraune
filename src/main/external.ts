// Adressen im System-Browser öffnen. Test-Instanzen (LEITSTAND_TEST=1) öffnen nie wirklich etwas: die Adresse landet im
// Log und – falls LEITSTAND_OPEN_LOG gesetzt ist – als Zeile in dieser Datei, damit Tests sie abholen können.
import { appendFileSync } from 'node:fs'
import { shell } from 'electron'

const opened: string[] = []

export async function openExternal(url: string): Promise<void> {
  if (process.env.LEITSTAND_TEST === '1') {
    opened.push(url)
    console.log(`[test] Browser-Aufruf abgefangen: ${url.replace(/#.*$/, '#…')}`)
    const file = process.env.LEITSTAND_OPEN_LOG
    if (file) appendFileSync(file, url + '\n')
    return
  }
  await shell.openExternal(url)
}

/** in Test-Instanzen abgefangene Adressen (sonst leer) */
export function interceptedUrls(): readonly string[] {
  return opened
}
