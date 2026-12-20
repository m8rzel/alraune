// Daten über alle verbundenen Macs zusammenführen.
import { INBOX_PROJECT_ID, type Device, type Project } from '@/api/contract'
import type { MacResult } from './data'

export interface ProjectRef {
  project: Project
  macId: string
  deviceName: string
}

/**
 * Projekte aller Macs, je Projekt-ID einmal. Ein Projekt, das auf einem Mac gesperrt ist (lockedByDevice), läuft auf
 * einem anderen – dann gewinnt der Mac, auf dem es frei ist.
 */
export function mergeProjects(results: MacResult<Project[]>[]): ProjectRef[] {
  const byId = new Map<string, ProjectRef>()
  for (const r of results) {
    for (const p of r.data ?? []) {
      // „Ohne Projekt“ ist kein Projekt für die Listen, seine Chats stehen im Seitenmenü
      if (p.archived || p.id === INBOX_PROJECT_ID) continue
      const prev = byId.get(p.id)
      if (!prev || (prev.project.lockedByDevice && !p.lockedByDevice)) byId.set(p.id, { project: p, macId: r.conn.mac.id, deviceName: r.conn.mac.name })
    }
  }
  return [...byId.values()].sort((a, b) => Number(b.project.pinned) - Number(a.project.pinned) || b.project.updatedAt.localeCompare(a.project.updatedAt))
}

/**
 * Gerätenamen tolerant vergleichen: Ältere Macs melden der App den Rechnernamen („MacBook-Pro-von-Marcel.fritz.box“),
 * lockedByDevice trägt den Tailscale-Namen („MacBook Pro von Marcel“).
 */
export function sameDeviceName(a: string, b: string): boolean {
  const norm = (x: string) => x.trim().toLowerCase().replace(/\..*$/, '').replace(/[-_\s]+/g, ' ')
  return norm(a) === norm(b)
}

/** Mac-ID zum Gerätenamen aus lockedByDevice, falls dieser Mac eingetragen ist. */
export function macIdByName(results: { conn: { mac: { id: string; name: string } } }[], name: string | null): string | undefined {
  if (!name) return undefined
  return results.find((r) => sameDeviceName(r.conn.mac.name, name))?.conn.mac.id
}

/** Ist dieses Tailnet-Gerät der eingetragene Mac (Adresse als IP, mit Port oder MagicDNS-Name, oder gleicher Name)? */
export function deviceMatches(d: Device, mac: { address: string; name: string }): boolean {
  const a = mac.address.toLowerCase().replace(/:\d+$/, '')
  const host = d.hostname.toLowerCase()
  return (!!d.tailscaleIp && a === d.tailscaleIp) || a === host || a.startsWith(`${host}.`) || (!!mac.name && mac.name === d.name)
}
