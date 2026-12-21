// Tresor „Geheimnisse für Live-Seiten“ (Stufe 5): Name → verschlüsselter Wert (safeStorage über secretCipher, wie bei
// den Connectors) und die Hosts, an die er gehen darf. Der Wert verlässt den Hauptprozess nie: die Oberfläche sieht nur
// Namen und Hosts, die Seite nur Platzhalter ({{secret:NAME}}), Antworten werden geschwärzt (runtime/fetch.ts).
// Die Freigabe je Host legt die Person fest, nicht die Seite – eine Seite kann ein Geheimnis so nicht an einen anderen
// Host aus ihrer Liste schicken.
import { ARTIFACT_HOST_RE } from '@protocol'
import type { RuntimeSecretView } from '@shared/api/runtime'
import { getRepo } from '../context'
import { secretCipher } from '../hub/connectors'
import { hostAllowed } from '../sync/artifact-policy'
import { SECRET_NAME_RE, type SecretSource } from './fetch'
import { t } from '@shared/i18n'

export const SECRETS_KEY = 'runtime.secrets'
const MAX_SECRETS = 50
const MAX_VALUE = 8192

interface Stored {
  value: string
  hosts: string[]
  updatedAt: string
}

function readAll(): Record<string, Stored> {
  const v = getRepo().getSetting<Record<string, Stored>>(SECRETS_KEY, {})
  return v && typeof v === 'object' ? v : {}
}

export function listSecrets(): RuntimeSecretView[] {
  return Object.entries(readAll())
    .map(([name, s]) => ({ name, hosts: s.hosts, updatedAt: s.updatedAt }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Host-Liste aus der Oberfläche: exakt oder *.domain, Kleinbuchstaben, ohne Schema */
function cleanHosts(hosts: unknown): string[] {
  if (!Array.isArray(hosts) || hosts.length < 1 || hosts.length > 20) throw new Error(t('Enter at least one host (at most 20), e.g. api.github.com'))
  const out = hosts.map((h) => (typeof h === 'string' ? h.trim().toLowerCase() : ''))
  for (const h of out)
    if (h.length > 253 || !ARTIFACT_HOST_RE.test(h) || (h.startsWith('*.') && h.split('.').length < 3))
      throw new Error(t('“{host}” isn’t a valid host. Only the name, e.g. api.github.com or *.example.com', { host: h || t('(empty)') }))
  return [...new Set(out)]
}

export function saveSecret(input: { name: unknown; value?: unknown; hosts: unknown }): RuntimeSecretView[] {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!SECRET_NAME_RE.test(name)) throw new Error(t('Name: uppercase letters, digits and _, starting with a letter (e.g. GITHUB_TOKEN)'))
  const hosts = cleanHosts(input.hosts)
  const all = readAll()
  const prev = all[name]
  const value = typeof input.value === 'string' ? input.value : ''
  if (!prev && !value) throw new Error(t('Value missing'))
  if (value.length > MAX_VALUE) throw new Error(t('Value is too long (at most 8192 characters)'))
  if (value && value.length < 4) throw new Error(t('Value is too short (at least 4 characters, otherwise it can’t be redacted safely)'))
  if (/[\r\n\0]/.test(value)) throw new Error(t('Value may not contain line breaks'))
  if (!prev && Object.keys(all).length >= MAX_SECRETS) throw new Error(t('At most {count} secrets', { count: MAX_SECRETS }))
  all[name] = { value: value ? secretCipher().encrypt(value) : prev.value, hosts, updatedAt: new Date().toISOString() }
  getRepo().setSetting(SECRETS_KEY, all)
  return listSecrets()
}

export function removeSecret(name: unknown): RuntimeSecretView[] {
  const all = readAll()
  if (typeof name === 'string' && all[name]) {
    delete all[name]
    getRepo().setSetting(SECRETS_KEY, all)
  }
  return listSecrets()
}

function decrypt(s: Stored): string | null {
  try {
    return secretCipher().decrypt(s.value)
  } catch {
    return null
  }
}

/** Quelle für fetch: Wert nur für freigegebene Hosts; allValues zum Schwärzen */
export function vaultSource(): SecretSource {
  const all = readAll()
  return {
    valueFor(name, host) {
      const s = all[name]
      if (!s || !hostAllowed(s.hosts, host)) return null
      return decrypt(s)
    },
    allValues() {
      return Object.values(all)
        .map(decrypt)
        .filter((v): v is string => !!v)
    }
  }
}

/** Fehlende Geheimnisse für einen Host (Hinweis im Zustimmungsdialog) */
export function missingSecrets(names: readonly string[], host: string): string[] {
  const all = readAll()
  return names.filter((n) => !all[n] || !hostAllowed(all[n].hosts, host))
}
