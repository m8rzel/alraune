// Google Workspace as connectors: Google runs the MCP servers itself, but does not register clients automatically and
// offers every permission of a service. So Alraune brings its own Google client, asks only for the permissions the
// tools need, and requests a refresh token so the sign-in lasts.
import type { CatalogEntry } from '@shared/api/hub'
import { t } from '@shared/i18n'

/** Google Cloud project "Alraune" (alraune-518607), client type desktop app. Public, like every client ID. */
const CLIENT_ID = '924840442832-7704mf6ormlf8mvi4lt0i0ctpht1q6ve.apps.googleusercontent.com'
/** Set at build time from GOOGLE_OAUTH_CLIENT_SECRET (electron.vite.config.ts), never in the repository. */
declare const __GOOGLE_OAUTH_CLIENT_SECRET__: string | undefined
let clientSecret = typeof __GOOGLE_OAUTH_CLIENT_SECRET__ === 'string' ? __GOOGLE_OAUTH_CLIENT_SECRET__ : ''
/** Tests only. */
export function setGoogleClientSecret(secret: string): void {
  clientSecret = secret
}

const scope = (name: string) => `https://www.googleapis.com/auth/${name}`

interface GoogleService {
  id: string
  title: string
  /** English source text, translated when shown. */
  description: string
  host: string
  scopes: string[]
  /** Shown without a search term. */
  featured?: boolean
}

// Smallest set of permissions with which the service's tools work, per Google's MCP tool reference. Deliberately left
// out: gmail.settings.basic (mail filters) and full drive access (changing files that Alraune did not create).
const SERVICES: GoogleService[] = [
  { id: 'gmail', title: 'Gmail', description: 'Search and read mail, write drafts, send and label messages', host: 'gmailmcp.googleapis.com', scopes: [scope('gmail.modify')], featured: true },
  { id: 'google-calendar', title: 'Google Calendar', description: 'Read, create and change events, find free times', host: 'calendarmcp.googleapis.com', scopes: [scope('calendar.calendarlist.readonly'), scope('calendar.events.freebusy'), scope('calendar.events')], featured: true },
  { id: 'google-drive', title: 'Google Drive', description: 'Search and read files, create new ones', host: 'drivemcp.googleapis.com', scopes: [scope('drive.readonly'), scope('drive.file')], featured: true },
  { id: 'google-docs', title: 'Google Docs', description: 'Read and edit documents', host: 'docsmcp.googleapis.com', scopes: [scope('documents')] },
  { id: 'google-sheets', title: 'Google Sheets', description: 'Read and edit spreadsheets', host: 'sheetsmcp.googleapis.com', scopes: [scope('spreadsheets')] },
  { id: 'google-slides', title: 'Google Slides', description: 'Read and edit presentations', host: 'slidesmcp.googleapis.com', scopes: [scope('presentations')] },
  { id: 'google-tasks', title: 'Google Tasks', description: 'Read, create and complete tasks', host: 'tasksmcp.googleapis.com', scopes: [scope('tasks')] },
  { id: 'google-contacts', title: 'Google Contacts', description: 'Search contacts and the company directory', host: 'people.googleapis.com', scopes: [scope('contacts.readonly'), scope('directory.readonly'), scope('userinfo.profile')] }
]

/** Exact host over https: only Google itself may ever receive Alraune's client. */
function serviceOf(url: string | null | undefined): GoogleService | undefined {
  try {
    const u = new URL(url ?? '')
    return u.protocol === 'https:' && !u.port ? SERVICES.find((s) => s.host === u.hostname) : undefined
  } catch {
    return undefined
  }
}

/** Permissions to request for this server; undefined = not a Google service, the server decides. */
export const googleScope = (url: string | null | undefined): string | undefined => serviceOf(url)?.scopes.join(' ')

/** Alraune's own Google client; undefined for other servers and in builds without the secret. */
export function builtInClient(url: string | null | undefined): { client_id: string; client_secret: string } | undefined {
  return clientSecret && serviceOf(url) ? { client_id: CLIENT_ID, client_secret: clientSecret } : undefined
}

/** Google only issues a refresh token with access_type=offline, and on a repeated sign-in only if consent is asked again. */
export function requestOfflineAccess(url: URL): void {
  if (url.hostname !== 'accounts.google.com') return
  url.searchParams.set('access_type', 'offline')
  const prompt = (url.searchParams.get('prompt') ?? '').split(' ').filter((p) => p && p !== 'none')
  url.searchParams.set('prompt', [...new Set([...prompt, 'consent'])].join(' '))
}

const entryOf = (s: GoogleService): CatalogEntry => {
  const url = `https://${s.host}/mcp/v1`
  return {
    id: `com.google/${s.id}@`,
    name: `com.google/${s.id}`,
    title: s.title,
    description: t(s.description),
    version: null,
    publisher: 'google.com',
    publisherKind: 'domain',
    repository: null,
    website: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    options: [{ id: 'remote:0', kind: 'remote', label: t('Remote server'), url, command: null, args: [], version: null, inputs: [], fromPublisher: true, unsupported: null }]
  }
}

/** Google's services for the catalog; empty in builds without the client, because signing in would fail there. */
export function googleCatalog(query = ''): CatalogEntry[] {
  if (!clientSecret) return []
  const q = query.trim().toLowerCase()
  return SERVICES.filter((s) => (q ? `google workspace ${s.title}`.toLowerCase().includes(q) : s.featured)).map(entryOf)
}

export function googleCatalogEntry(name: string): CatalogEntry | undefined {
  const s = clientSecret ? SERVICES.find((x) => `com.google/${x.id}` === name) : undefined
  return s && entryOf(s)
}
