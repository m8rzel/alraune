// Sicherheitscode zum Vergleichen zwischen zwei Personen (wie Signal): 60 Ziffern in 12 Fünfergruppen,
// je 30 Ziffern pro Person aus ihrem Signatur- UND Box-Schlüssel, sortiert, damit beide denselben Code sehen.
// Der Box-Schlüssel gehört dazu, weil an ihn verschlossen wird: sonst könnte der Server bei passendem Code einen
// eigenen Box-Schlüssel unterschieben.
import { sodium, unb64, utf8 } from './sodium'

export interface SafetyKeys { signPublic: string; boxPublic: string }

async function half(k: SafetyKeys): Promise<string> {
  const s = await sodium()
  let h = s.crypto_generichash(32, utf8('alraune-safety-v2\n' + k.signPublic + '\n' + k.boxPublic), null)
  for (let i = 0; i < 1024; i++) h = s.crypto_generichash(32, h, null)
  let out = ''
  for (let i = 0; i < 30; i += 5) {
    let v = 0
    for (let j = 0; j < 5; j++) v = v * 256 + h[i + j]
    out += (v % 100000).toString().padStart(5, '0')
  }
  return out
}

export async function safetyCode(keysA: SafetyKeys, keysB: SafetyKeys): Promise<string> {
  for (const k of [keysA, keysB]) {
    unb64(k.signPublic)
    unb64(k.boxPublic)
  }
  const [a, b] = await Promise.all([half(keysA), half(keysB)])
  const joined = [a, b].sort().join('')
  return joined.match(/.{5}/g)!.join(' ')
}
