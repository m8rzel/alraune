// Open addresses in the system browser. Test instances (LEITSTAND_TEST=1) never actually open anything: the address goes to the
// log and – if LEITSTAND_OPEN_LOG is set – as a line into that file, so that tests can pick it up.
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

/** addresses intercepted in test instances (otherwise empty) */
export function interceptedUrls(): readonly string[] {
  return opened
}
