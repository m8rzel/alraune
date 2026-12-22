// The user's own Claude settings (~/.claude/settings.json) – read only, never written.
// Where they are stricter than the Leitstand level, the permissions overview shows a notice.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { PermissionLevel } from '@shared/api/phase2'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

export interface ClaudeUserPermissions {
  deny: string[]
  ask: string[]
  defaultMode: string | null
  /** "disableBypassPermissionsMode": "disable" – then Claude Code doesn't allow the "Frei" level. */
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

/** Notices for the permissions overview (Claude Code) where ~/.claude/settings.json is stricter than the Leitstand level. */
export function claudeUserSettingsHints(s: ClaudeUserPermissions | null, level: PermissionLevel): string[] {
  if (!s) return []
  const out: string[] = []
  if (s.deny.length) out.push(t('Your ~/.claude/settings.json blocks {list} – Claude Code rejects it, even if {product} allows it', { list: list(s.deny), product: PRODUCT_NAME }))
  if (s.ask.length && level !== 'ask')
    out.push(
      level === 'free'
        ? t('Your ~/.claude/settings.json asks for {list} – in the level “Unrestricted” Claude Code decides itself (bypassPermissions)', { list: list(s.ask) })
        : t('Your ~/.claude/settings.json asks for {list} – these requests go to {product} and are decided by the level', { list: list(s.ask), product: PRODUCT_NAME })
    )
  if (level === 'free' && s.bypassDisabled) out.push(t('Your ~/.claude/settings.json forbids bypassPermissions – Claude Code then runs with asking via {product}', { product: PRODUCT_NAME }))
  return out
}
