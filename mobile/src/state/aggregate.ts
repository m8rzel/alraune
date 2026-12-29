// Merge data across all connected Macs.
import type { Device, Project } from '@/api/contract'
import { uniqueProjects, type ProjectRef } from '@/lib/sidebar'
import type { MacResult } from './data'

export type { ProjectRef }

/** Projects of all Macs, once per project (lib/sidebar.ts), for choosing one: pinned first, then by last activity. */
export function mergeProjects(results: MacResult<Project[]>[]): ProjectRef[] {
  return uniqueProjects(results.map((r) => ({ macId: r.conn.mac.id, deviceName: r.conn.mac.name, projects: r.data ?? [] }))).sort(
    (a, b) => Number(b.project.pinned) - Number(a.project.pinned) || b.project.updatedAt.localeCompare(a.project.updatedAt)
  )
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
