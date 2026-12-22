// Safety code for comparison between two people (like Signal): 60 digits in 12 groups of five,
// 30 digits per person from their signing AND box key, sorted so both see the same code.
// The box key is included because things are sealed to it: otherwise the server could slip in a box key of its own
// with a matching code.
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
