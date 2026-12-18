// Zielgerät aus einer freien Angabe finden („mach auf dem Mac mini weiter“). Der Koordinator kennt die
// genauen Tailscale-Namen („Mac mini von …“) nicht; deshalb erst exakt, dann tolerant, nie raten bei Mehrdeutigkeit.
import type { Device } from '@shared/types'
import { PRODUCT_NAME } from '@shared/brand'

export type DeviceMatch = { device: Device } | { error: string }

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim()

function describe(d: Device): string {
  const state = !d.online ? 'offline' : d.leitstandRunning ? `${PRODUCT_NAME} läuft` : `online, ${PRODUCT_NAME} aus`
  return `„${d.name}“ (${state})`
}

export function resolveDevice(devices: Device[], query: string): DeviceMatch {
  const others = devices.filter((d) => !d.isSelf)
  const q = query.trim()
  const self = devices.find((d) => d.isSelf && (d.id === q || norm(d.name) === norm(q) || norm(d.hostname) === norm(q)))
  if (self) return { error: 'Das ist dieses Gerät.' }
  const exact = others.filter((d) => d.id === q || norm(d.name) === norm(q) || norm(d.hostname) === norm(q))
  let hits = exact
  if (!hits.length && norm(q)) {
    const words = norm(q).split(' ')
    hits = others.filter((d) => {
      const hay = ` ${norm(d.name)} ${norm(d.hostname)} `
      return words.every((w) => hay.includes(` ${w} `) || hay.includes(` ${w}`))
    })
  }
  // Mehrere Treffer: die erreichbaren mit laufendem Leitstand bevorzugen
  if (hits.length > 1) {
    const ready = hits.filter((d) => d.online && d.leitstandRunning)
    if (ready.length === 1) hits = ready
  }
  if (hits.length === 1) return { device: hits[0] }
  const list = others
    .sort((a, b) => Number(b.online && b.leitstandRunning) - Number(a.online && a.leitstandRunning))
    .slice(0, 8)
    .map(describe)
    .join(', ')
  if (!hits.length) return { error: `Gerät „${q}“ nicht gefunden. Bekannte Geräte: ${list || 'keine'}.` }
  return { error: `„${q}“ ist nicht eindeutig: ${hits.map(describe).join(', ')}. Bitte genauer angeben.` }
}
