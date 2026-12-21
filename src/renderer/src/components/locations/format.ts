// Anzeige von Project.location ('local' | 'docker:<container>' | 'ssh:<host>').
import type { LocationKind } from '@shared/api/locations'
import { t } from '@shared/i18n'

export function splitLocation(location: string): { kind: LocationKind; target: string } {
  const [k, ...rest] = (location || 'local').split(':')
  if (k === 'docker' || k === 'ssh') return { kind: k, target: rest.join(':') }
  return { kind: 'local', target: '' }
}

export function joinLocation(kind: LocationKind, target: string): string {
  return kind === 'local' ? 'local' : `${kind}:${target.trim()}`
}

export function describeLocation(location: string): string {
  const { kind, target } = splitLocation(location)
  if (kind === 'docker') return `Docker · ${target}`
  if (kind === 'ssh') return `SSH · ${target}`
  return t('Local on this Mac')
}
