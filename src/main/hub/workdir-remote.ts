// Ablage .leitstand/artifacts/ am SSH-Ziel: auflisten (Größe, Zeit, SHA-1) und einzelne Dateien holen, nur lesend.
// Gleiche Regeln wie lokal: nur echte Dateien direkt im Ordner, keine Symlinks (auch nicht als Ordner), max. 20 MB.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { HubArtifact, WorkdirArtifactFile } from '@shared/api/hub'
import { runRemoteScript, shq } from '../locations/remote'
import { t } from '@shared/i18n'
import { adoptFromFile, listWorkdirArtifacts, adoptWorkdirArtifact, sshWorkdir, workdirOrigin, WORKDIR_ARTIFACTS_DIR } from './library'

const MAX_REMOTE_BYTES = 20 * 1024 * 1024
/** Die Leiste lädt bei jedem thread.updated neu – am SSH-Ziel höchstens alle 15 s fragen, laufende Abfragen teilen. */
const REMOTE_LIST_TTL_MS = 15_000
// Cache gilt nur, solange sich der Thread-Status nicht ändert (Lauf fertig → sofort neu lesen); Fehlschläge werden nicht gemerkt.
const remoteListCache = new Map<string, { at: number; status: string; files: Promise<{ name: string; size: number; mtime: number; sha1: string }[]> }>()

function remoteList(threadId: string, status: string, host: string, dir: string): Promise<{ name: string; size: number; mtime: number; sha1: string }[]> {
  const hit = remoteListCache.get(threadId)
  if (hit && hit.status === status && Date.now() - hit.at < REMOTE_LIST_TTL_MS) return hit.files
  const files = runRemoteScript({ kind: 'ssh', host }, remoteListScript(dir), { timeoutMs: 20000 }).then((r) => {
    if (r && r.code === 0) return parseRemoteList(r.stdout)
    remoteListCache.delete(threadId)
    return []
  })
  remoteListCache.set(threadId, { at: Date.now(), status, files })
  return files
}
const SAFE_NAME = /^[^/\0]+$/

/** Skript: listet Dateien als „größe<TAB>mtime<TAB>sha1<TAB>name“; nichts, wenn Ordner fehlt oder ein Symlink ist. */
export function remoteListScript(dir: string): string {
  return [
    `w=${shq(dir)}; d="$w/.leitstand/artifacts"`,
    '[ -d "$d" ] && [ ! -L "$w/.leitstand" ] && [ ! -L "$d" ] || exit 0',
    'cd "$d" || exit 0',
    'for f in *; do',
    '  [ -f "$f" ] && [ ! -L "$f" ] || continue',
    '  case "$f" in .*) continue;; esac',
    '  s=$(wc -c < "$f" | tr -d " ")',
    `  [ "$s" -le ${MAX_REMOTE_BYTES} ] || continue`,
    '  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")',
    '  h=$( (sha1sum < "$f" 2>/dev/null || shasum < "$f") | cut -d" " -f1)',
    `  printf '%s\\t%s\\t%s\\t%s\\n' "$s" "$m" "$h" "$f"`,
    'done'
  ].join('\n')
}

export function parseRemoteList(out: string): { name: string; size: number; mtime: number; sha1: string }[] {
  return out
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((p) => p.length === 4 && SAFE_NAME.test(p[3]) && /^\d+$/.test(p[0]) && /^[0-9a-f]{40}$/.test(p[2]))
    .map(([size, mtime, sha1, name]) => ({ name, size: Number(size), mtime: Number(mtime) || 0, sha1 }))
}

/** Liste für jeden Ort: lokal/Docker direkt, SSH per Skript am Ziel. */
export async function listWorkdirArtifactsAny(threadId: string): Promise<WorkdirArtifactFile[]> {
  let ssh: ReturnType<typeof sshWorkdir>
  try {
    ssh = sshWorkdir(threadId)
  } catch {
    return []
  }
  if (!ssh) return listWorkdirArtifacts(threadId)
  return (await remoteList(threadId, ssh.status, ssh.host, ssh.dir))
    .filter((f) => f.size <= MAX_REMOTE_BYTES)
    .map((f) => {
      const o = workdirOrigin(threadId, f.name)
      return {
        relPath: join(WORKDIR_ARTIFACTS_DIR, f.name),
        size: f.size,
        modifiedAt: new Date(f.mtime * 1000).toISOString(),
        artifactId: o.artifactId,
        upToDate: !!o.storedHash && o.storedHash === f.sha1
      }
    })
    .sort((x, y) => y.modifiedAt.localeCompare(x.modifiedAt))
}

/** Übernahme für jeden Ort; am SSH-Ziel wird die Datei per base64 geholt (nur echte Datei, kein Symlink). */
export async function adoptWorkdirArtifactAny(threadId: string, relPath: string): Promise<HubArtifact> {
  const ssh = sshWorkdir(threadId)
  if (!ssh) return adoptWorkdirArtifact(threadId, relPath)
  const name = basename(relPath)
  if (join(WORKDIR_ARTIFACTS_DIR, name) !== join(relPath) || !SAFE_NAME.test(name) || name.startsWith('.')) throw new Error(t('Only files directly under .leitstand/artifacts/'))
  const script = [
    `w=${shq(ssh.dir)}; d="$w/.leitstand/artifacts"; f="$d/"${shq(name)}`,
    `[ ! -L "$w/.leitstand" ] && [ ! -L "$d" ] && [ -f "$f" ] && [ ! -L "$f" ] || { echo ${shq(t('File not found (links are not imported)'))} >&2; exit 3; }`,
    `[ "$(wc -c < "$f" | tr -d " ")" -le ${MAX_REMOTE_BYTES} ] || { echo ${shq(t('File is larger than 20 MB'))} >&2; exit 4; }`,
    'base64 < "$f"'
  ].join('\n')
  const r = await runRemoteScript({ kind: 'ssh', host: ssh.host }, script, { timeoutMs: 60000, maxBuffer: Math.ceil(MAX_REMOTE_BYTES * 1.4) })
  if (!r) throw new Error(t('{host} is not reachable', { host: ssh.host }))
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || t('Fetching failed (code {code})', { code: r.code }))
  const tmp = mkdtempSync(join(tmpdir(), 'leitstand-remote-art-'))
  try {
    const file = join(tmp, name)
    writeFileSync(file, Buffer.from(r.stdout.replace(/\s+/g, ''), 'base64'))
    return adoptFromFile(threadId, name, file)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
    remoteListCache.delete(threadId)
  }
}
