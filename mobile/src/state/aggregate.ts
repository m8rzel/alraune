// Merge data across all connected Macs.
import { INBOX_PROJECT_ID, type Device, type Project } from '@/api/contract'
import type { MacResult } from './data'

export interface ProjectRef {
  project: Project
  macId: string
  deviceName: string
}

/**
 * Projects of all Macs, once per project ID. A project that is locked on one Mac (lockedByDevice) runs on
 * another one – then the Mac on which it is free wins.
 */
export function mergeProjects(results: MacResult<Project[]>[]): ProjectRef[] {
  const byId = new Map<string, ProjectRef>()
  for (const r of results) {
    for (const p of r.data ?? []) {
      // 'Ohne Projekt' is not a project for the lists, its chats are in the side menu
      if (p.archived || p.id === INBOX_PROJECT_ID) continue
      const prev = byId.get(p.id)
      if (!prev || (prev.project.lockedByDevice && !p.lockedByDevice)) byId.set(p.id, { project: p, macId: r.conn.mac.id, deviceName: r.conn.mac.name })
    }
  }
  return [...byId.values()].sort((a, b) => Number(b.project.pinned) - Number(a.project.pinned) || b.project.updatedAt.localeCompare(a.project.updatedAt))
}

/**
 * Compare device names tolerantly: older Macs report the computer name to the app ("MacBook-Pro-von-Marcel.fritz.box"),
 * lockedByDevice carries the Tailscale name ("MacBook Pro von Marcel").
 */
export function sameDeviceName(a: string, b: string): boolean {
  const norm = (x: string) => x.trim().toLowerCase().replace(/\..*$/, '').replace(/[-_\s]+/g, ' ')
  return norm(a) === norm(b)
}

/** Mac ID for the device name from lockedByDevice, if this Mac is registered. */
export function macIdByName(results: { conn: { mac: { id: string; name: string } } }[], name: string | null): string | undefined {
  if (!name) return undefined
  return results.find((r) => sameDeviceName(r.conn.mac.name, name))?.conn.mac.id
}

/** Is this tailnet device the registered Mac (address as IP, with port or MagicDNS name, or the same name)? */
export function deviceMatches(d: Device, mac: { address: string; name: string }): boolean {
  const a = mac.address.toLowerCase().replace(/:\d+$/, '')
  const host = d.hostname.toLowerCase()
  return (!!d.tailscaleIp && a === d.tailscaleIp) || a === host || a.startsWith(`${host}.`) || (!!mac.name && mac.name === d.name)
}
