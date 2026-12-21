// chrome.i18n for tests of the Chrome extension: texts from extensions/chrome/_locales/<locale>/messages.json,
// with placeholders like chrome.i18n.getMessage (named $NAME$ → content "$1" → substitution).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

type Messages = Record<string, { message: string; placeholders?: Record<string, { content: string }> }>

export function extensionMessages(locale: 'en' | 'de'): Messages {
  return JSON.parse(readFileSync(join(__dirname, '..', 'extensions/chrome/_locales', locale, 'messages.json'), 'utf8')) as Messages
}

export function stubChromeI18n(locale: 'en' | 'de' = 'de'): void {
  const messages = extensionMessages(locale)
  const getMessage = (key: string, subs: string[] = []): string => {
    const m = messages[key]
    if (!m) return ''
    return m.message.replace(/\$([A-Za-z0-9_]+)\$/g, (_all, name: string) =>
      (m.placeholders?.[name.toLowerCase()]?.content ?? '').replace(/\$(\d)/g, (_x, i: string) => subs[Number(i) - 1] ?? '')
    )
  }
  const g = globalThis as unknown as { chrome?: Record<string, unknown> }
  g.chrome = { ...(g.chrome ?? {}), i18n: { getMessage } }
}
