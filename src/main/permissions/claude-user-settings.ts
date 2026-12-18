// Eigene Claude-Einstellungen des Nutzers (~/.claude/settings.json) – nur lesen, nie schreiben.
// Wo sie strenger sind als die Leitstand-Stufe, zeigt die Rechte-Übersicht einen Hinweis.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { PermissionLevel } from '@shared/api/phase2'
import { PRODUCT_NAME } from '@shared/brand'

export interface ClaudeUserPermissions {
  deny: string[]
  ask: string[]
  defaultMode: string | null
  /** „disableBypassPermissionsMode": "disable" – dann lässt Claude Code die Stufe „Frei“ nicht zu. */
  bypassDisabled: boolean
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

export function parseClaudeUserSettings(text: string): ClaudeUserPermissions | null {
  try {
    const j = JSON.parse(text) as { permissions?: Record<string, unknown> }
    const p = j?.permissions ?? {}
    return {
      deny: strings(p.deny),
      ask: strings(p.ask),
      defaultMode: typeof p.defaultMode === 'string' ? p.defaultMode : null,
      bypassDisabled: p.disableBypassPermissionsMode === 'disable'
    }
  } catch {
    return null
  }
}

export function readClaudeUserSettings(home = homedir()): ClaudeUserPermissions | null {
  try {
    return parseClaudeUserSettings(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'))
  } catch {
    return null
  }
}

const list = (xs: string[]) => (xs.length > 4 ? `${xs.slice(0, 4).join(', ')} … (${xs.length})` : xs.join(', '))

/** Hinweise für die Rechte-Übersicht (Claude Code), wo ~/.claude/settings.json strenger ist als die Leitstand-Stufe. */
export function claudeUserSettingsHints(s: ClaudeUserPermissions | null, level: PermissionLevel): string[] {
  if (!s) return []
  const out: string[] = []
  if (s.deny.length) out.push(`Deine ~/.claude/settings.json sperrt ${list(s.deny)} – Claude Code lehnt das ab, auch wenn ${PRODUCT_NAME} es erlaubt`)
  if (s.ask.length && level !== 'ask')
    out.push(
      level === 'free'
        ? `Deine ~/.claude/settings.json fragt bei ${list(s.ask)} – in der Stufe „Frei“ entscheidet Claude Code selbst (bypassPermissions)`
        : `Deine ~/.claude/settings.json fragt bei ${list(s.ask)} – diese Anfragen landen bei ${PRODUCT_NAME} und werden nach der Stufe entschieden`
    )
  if (level === 'free' && s.bypassDisabled) out.push(`Deine ~/.claude/settings.json verbietet bypassPermissions – Claude Code läuft dann mit Rückfrage über ${PRODUCT_NAME}`)
  return out
}
