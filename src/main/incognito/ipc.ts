// IPC des Inkognito-Chats (incognito.*). Bewusst nicht in REMOTE_CHANNELS: nur von den Fenstern dieses Macs aus.
import { HARNESS_IDS } from '@shared/types'
import { handle } from '../ipc/handle'
import { cleanupLeftoverIncognito, endIncognito, sendIncognito, startIncognito, stopIncognito } from './chat'

export function registerIncognitoIpc(): void {
  // Reste eines Absturzes zuerst wegräumen
  try {
    const n = cleanupLeftoverIncognito()
    if (n) console.log(`[incognito] Reste von ${n} Inkognito-Chat(s) aufgeräumt`)
  } catch (err) {
    console.error('[incognito] Aufräumen beim Start fehlgeschlagen:', (err as Error).message)
  }
  handle('incognito.start', (input) =>
    startIncognito({
      prompt: typeof input?.prompt === 'string' ? input.prompt : '',
      harness: input?.harness && HARNESS_IDS.includes(input.harness) ? input.harness : null,
      model: typeof input?.model === 'string' ? input.model : null
    })
  )
  handle('incognito.send', (chatId, text) => sendIncognito(String(chatId), String(text ?? '')))
  handle('incognito.stop', (chatId) => stopIncognito(String(chatId)))
  handle('incognito.end', (chatId) => endIncognito(String(chatId)))
}
