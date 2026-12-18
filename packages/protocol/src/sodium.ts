// libsodium einmal laden (WebAssembly); alle Bausteine gehen über diese Funktion.
import _sodium from 'libsodium-wrappers-sumo'

export type Sodium = typeof _sodium
let ready: Promise<Sodium> | null = null

export function sodium(): Promise<Sodium> {
  return (ready ??= _sodium.ready.then(() => _sodium))
}

const enc = new TextEncoder()
const dec = new TextDecoder()
export const utf8 = (s: string): Uint8Array => enc.encode(s)
export const fromUtf8 = (b: Uint8Array): string => dec.decode(b)

/** base64url ohne Auffüllung (auch im Browser ohne Buffer) */
export function b64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function unb64(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('Ungültige Kodierung')
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Bytes nach dem Gebrauch überschreiben (best effort; JS gibt keine Garantie) */
export function wipe(...arrs: (Uint8Array | undefined | null)[]): void {
  for (const a of arrs) a?.fill(0)
}
