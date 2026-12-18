// Sicherheitscode zum Vergleichen zwischen zwei Personen (wie Signal): 60 Ziffern in 12 Fünfergruppen,
// je 30 Ziffern pro Person aus ihrem Signatur-Schlüssel, sortiert, damit beide denselben Code sehen.
import { sodium, unb64, utf8 } from './sodium'

async function half(signPublic: string): Promise<string> {
  const s = await sodium()
  let h = s.crypto_generichash(32, utf8('alraune-safety-v1\n' + signPublic), null)
  for (let i = 0; i < 1024; i++) h = s.crypto_generichash(32, h, null)
  let out = ''
  for (let i = 0; i < 30; i += 5) {
    let v = 0
    for (let j = 0; j < 5; j++) v = v * 256 + h[i + j]
    out += (v % 100000).toString().padStart(5, '0')
  }
  return out
}

export async function safetyCode(signPublicA: string, signPublicB: string): Promise<string> {
  unb64(signPublicA)
  unb64(signPublicB)
  const [a, b] = await Promise.all([half(signPublicA), half(signPublicB)])
  const joined = [a, b].sort().join('')
  return joined.match(/.{5}/g)!.join(' ')
}
