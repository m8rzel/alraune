// Why a local MCP server did not start, in plain words. The original message (secrets already removed) stays behind it.
import { t } from '@shared/i18n'

const INSTALL: Record<string, () => string> = {
  npx: () => t('npx is missing on this computer. Install Node.js (nodejs.org), then check again.'),
  node: () => t('Node.js is missing on this computer. Install it (nodejs.org), then check again.'),
  uvx: () => t('uvx is missing on this computer. Install uv (docs.astral.sh/uv), then check again.'),
  uv: () => t('uv is missing on this computer. Install it (docs.astral.sh/uv), then check again.'),
  docker: () => t('Docker is missing on this computer. Install Docker Desktop or OrbStack, then check again.')
}

const baseOf = (command: string | null): string => (command ?? '').split(/[/\\]/).pop()!.replace(/\.(exe|cmd)$/, '')
const notFound = (command: string | null): string => (INSTALL[baseOf(command)] ?? (() => t('“{command}” was not found on this computer.', { command: command ?? '' })))()

/** For a connector from another computer: what this one lacks, null = nothing. */
export function missingHere(command: string, found: boolean, paths: string[]): string | null {
  const parts = [
    ...(found ? [] : [notFound(command)]),
    ...(paths.length ? [t('Missing on this computer: {list}. Create it or change the path under “Edit”.', { list: paths.join(', ') })] : [])
  ]
  return parts.length ? parts.join(' ').slice(0, 700) : null
}

/** First matching cause; order matters: a missing repo sign-in also ends the process, for example. */
export function explainStartError(command: string | null, raw: string): string {
  const has = (re: RegExp) => re.test(raw)
  const why = (): string | null => {
    if (has(/spawn .*ENOENT|command not found: |ENOENT.*spawn/i)) return notFound(command)
    if (has(/Cannot connect to the Docker daemon|docker daemon is not running|failed to connect to the docker API|error during connect/i)) return t('Docker is not running. Start it, then check again.')
    if (has(/pull access denied|manifest unknown|manifest for .* not found|Unable to find image .*(denied|not found)|repository does not exist/i)) return t('The Docker image was not found or is private.')
    if (has(/Permission denied \(publickey|could not read Username|Host key verification failed|Repository not found|Authentication failed for|An unknown git error|code 128/i))
      return t('No access to the Git repo. Test your sign-in in the Terminal with “ssh -T git@github.com” or “gh auth login”.')
    if (has(/\bE404\b|ETARGET|No matching version|not found in the package registry|No solution found/i)) return t('The package or this version of it was not found.')
    if (has(/ENOTFOUND|EAI_AGAIN|ENETUNREACH|dns error|Could not resolve host/i)) return t('The package could not be loaded: no internet connection.')
    if (has(/\b401\b|unauthori[sz]ed|authentication (failed|required)|(invalid|wrong|incorrect|expired|missing).{0,20}(api.?key|token|credential|secret)|(api.?key|token|credentials?|_KEY|_TOKEN)\b.{0,30}(invalid|missing|required|not set|must be set|is not|rejected|expired|fehlt|falsch)/i))
      return t('The server does not accept the key or it is missing. Check the value.')
    if (has(/No response after|Keine Antwort nach/i)) return t('The server does not answer. The first start can take longer; check again in a moment.')
    if (has(/Connection closed|-32000/i)) return t('The server ended right after starting.')
    return null
  }
  const text = why()
  return (text ? `${text} (${raw})` : raw).slice(0, 700)
}
