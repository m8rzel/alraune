// Fixed versions for pasted commands: finds the package in the command, asks the registry for its current state and
// writes it into the argument (npm/PyPI version, Git commit, Docker digest). Only reads; nothing is downloaded or started.
import type { PastePin } from '@shared/connector-paste'
import { privateHost } from './connector-catalog'
import { githubCommit } from './connector-paste-links'

export interface PackageSpec {
  kind: PastePin['kind'] | 'other'
  argIndex: number
  arg: string
  /** Package, owner/repo or image without version */
  name: string
  /** Version, Git ref or tag as written; '' = none */
  version: string
  /** Already a fixed state? */
  fixed: boolean
}

const VERSION = /^v?\d+(\.\d+)+([-+.][A-Za-z0-9.+-]+)?$/
/** npm: 1.2 is a range, only three parts are a version */
const NPM_VERSION = /^v?\d+\.\d+\.\d+([-+][A-Za-z0-9.+-]+)?$/
const SHA = /^[0-9a-f]{7,40}$/i
const NPM = /^((?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*)(?:@([^@/\s]+))?$/i
const PYPI = /^([A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9,._-]+\])?)(?:(?:==|@)([A-Za-z0-9.+!_-]+))?$/

/** Docker options with a separate value (docker run --help); all others stand alone or contain "=". */
const DOCKER_VALUE =
  /^(-[aehlmpuvwc]|--(add-host|annotation|attach|cap-add|cap-drop|cgroupns|cidfile|cpus|cpu-shares|cpuset-cpus|device|dns|entrypoint|env|env-file|expose|gpus|group-add|hostname|ip|ipc|label|log-driver|log-opt|memory|memory-swap|mount|name|net|network|network-alias|pid|platform|publish|pull|restart|runtime|security-opt|shm-size|stop-signal|stop-timeout|storage-opt|sysctl|tmpfs|ulimit|user|userns|volume|volumes-from|workdir))$/

const gitSpec = (arg: string, python: boolean): Omit<PackageSpec, 'argIndex' | 'arg'> | null => {
  const gh = /^(?:github:|git\+(?:https:\/\/|ssh:\/\/git@)github\.com[/:])([\w.-]+\/[\w.-]+?)(?:\.git)?(?:([#@])([^#]*))?(#[^#]*)?$/.exec(arg) ?? (!python ? /^([\w-][\w.-]*\/[\w.-]+)(?:(#)([^#]*))?$/.exec(arg) : null)
  if (!gh) return /^(git\+|https?:|git@|file:|\.{0,2}\/)/.test(arg) ? { kind: 'other', name: arg.split(/[/:]/).pop()!.replace(/\.git.*$/, ''), version: '', fixed: true } : null
  // npm: #ref, pip: @ref (and #subdirectory=…)
  const version = gh[3] && !(python && gh[2] === '#') ? gh[3] : ''
  return { kind: 'git', name: gh[1], version, fixed: SHA.test(version) || VERSION.test(version) }
}

/** The package or image in a command, null if there is none (node script.js …). */
export function packageSpec(command: string, args: string[]): PackageSpec | null {
  const base = (command.split(/[/\\]/).pop() ?? '').replace(/\.(cmd|exe)$/, '')
  if (base === 'docker') {
    if (args[0] !== 'run') return null
    let i = 1
    while (i < args.length && args[i].startsWith('-')) i += DOCKER_VALUE.test(args[i]) ? 2 : 1
    const arg = args[i]
    if (!arg) return null
    const [ref, digest] = arg.split('@')
    const tag = /:([\w][\w.-]*)$/.exec(ref)?.[1] ?? ''
    return { kind: 'docker', argIndex: i, arg, name: tag ? ref.slice(0, -tag.length - 1) : ref, version: tag, fixed: !!digest || VERSION.test(tag) }
  }
  let rest = args
  let offset = 0
  if (base === 'uv' || base === 'pipx') {
    const run = args.indexOf('run')
    // "uv run" starts a local project, only "uv tool run" a package
    if (run < 0 || (base === 'uv' && args[run - 1] !== 'tool')) return null
    offset = run + 1
    rest = args.slice(offset)
  }
  const python = ['uvx', 'uv', 'pipx'].includes(base)
  if (!python && base !== 'npx' && base !== 'bunx') return null
  const source = python ? /^(--from|--spec)$/ : /^(-p|--package)$/
  const valued = python ? /^(--with|--with-editable|--python|-p|--index|--index-url|-i|--extra-index-url|--default-index|--find-links|-f|--env-file|--directory|--project|--cache-dir)$/ : /^(--registry|--userconfig|--cache|--prefix|-w|--workspace)$/
  let at = rest.findIndex((a) => source.test(a))
  const firstWord = rest.findIndex((a, i) => !a.startsWith('-') && !valued.test(rest[i - 1] ?? '') && !source.test(rest[i - 1] ?? ''))
  at = at >= 0 && (firstWord < 0 || at < firstWord) ? at + 1 : firstWord
  const arg = rest[at]
  if (arg === undefined) return null
  const git = gitSpec(arg, python)
  if (git) return { ...git, argIndex: offset + at, arg }
  const m = (python ? PYPI : NPM).exec(arg)
  if (!m) return null
  return { kind: python ? 'pypi' : 'npm', argIndex: offset + at, arg, name: m[1], version: m[2] ?? '', fixed: (python ? VERSION : NPM_VERSION).test(m[2] ?? '') }
}

// ---------- Current state from the registries ----------

let bases = { npm: 'https://registry.npmjs.org', pypi: 'https://pypi.org' }
/** Tests only: different registries. */
export function setPasteRegistries(b: Partial<typeof bases>): void {
  bases = { ...bases, ...b }
}
export const pasteRegistries = () => bases

export async function fetchJson(url: string, maxBytes = 20 * 1024 * 1024): Promise<Record<string, unknown> | null> {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } })
  if (!r.ok) {
    await r.body?.cancel().catch(() => undefined)
    if (r.status === 404) return null
    throw new Error(String(r.status))
  }
  const text = await limitedText(r, maxBytes)
  const v = text === null ? null : (JSON.parse(text) as unknown)
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
}

/** Body up to a limit; null = larger. */
export async function limitedText(r: Response, maxBytes: number): Promise<string | null> {
  const chunks: Uint8Array[] = []
  let n = 0
  const reader = r.body?.getReader()
  if (!reader) return ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks).toString('utf8')
    n += value.length
    if (n > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
}

/** Digest of a public image (registry protocol v2 with an anonymous token). */
async function dockerDigest(name: string, tag: string): Promise<string | null> {
  const [first, ...more] = name.split('/')
  const hosted = more.length > 0 && /[.:]|^localhost$/.test(first)
  const host = hosted ? first : 'registry-1.docker.io'
  const repo = hosted ? more.join('/') : more.length ? name : `library/${name}`
  if (!/^[a-z0-9.-]+$/i.test(host) || privateHost(host) || !/^[a-z0-9._/-]+$/.test(repo)) return null
  const url = `https://${host}/v2/${repo}/manifests/${tag || 'latest'}`
  const Accept = ['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json', 'application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'].join(', ')
  const head = (auth?: string) => fetch(url, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept, ...(auth ? { Authorization: auth } : {}) } })
  let r = await head()
  if (r.status === 401) {
    const how = r.headers.get('www-authenticate') ?? ''
    const part = (k: string) => new RegExp(`${k}="([^"]*)"`).exec(how)?.[1] ?? ''
    const realm = new URL(part('realm'))
    if (realm.protocol !== 'https:' || privateHost(realm.hostname)) return null
    realm.searchParams.set('service', part('service'))
    realm.searchParams.set('scope', `repository:${repo}:pull`)
    const token = await fetchJson(realm.toString(), 1024 * 1024)
    r = await head(`Bearer ${String(token?.token ?? token?.access_token ?? '')}`)
  }
  const digest = r.ok ? r.headers.get('docker-content-digest') : null
  return digest && /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : null
}

/** Can the next start load something else than this one? */
export function floats(command: string, args: string[]): boolean {
  const s = packageSpec(command, args)
  return !!s && (s.kind === 'other' ? /^(git\+|git@|https?:)/.test(s.arg) : !s.fixed)
}

/** The package behind a command is unknown to its registry (typo or removed). */
export class PackageMissing extends Error {}

/**
 * Current fixed state for a package without a version; null = already fixed or cannot be determined.
 * `ask`: the user has just pasted it; otherwise (background) nothing may open a sign-in dialog.
 */
export async function currentPin(command: string, args: string[], ask: boolean): Promise<PastePin | null> {
  const s = packageSpec(command, args)
  if (!s || s.fixed || s.kind === 'other') return null
  const pin = (fixed: string, label: string): PastePin => ({ kind: s.kind as PastePin['kind'], argIndex: s.argIndex, floating: s.arg, fixed, label })
  if (s.kind === 'npm') {
    const j = await fetchJson(`${bases.npm}/${s.name.replace('/', '%2F')}/${encodeURIComponent(s.version || 'latest')}`)
    if (!j) throw new PackageMissing(s.name)
    return typeof j.version === 'string' && VERSION.test(j.version) ? pin(`${s.name}@${j.version}`, j.version) : null
  }
  if (s.kind === 'pypi') {
    const j = await fetchJson(`${bases.pypi}/pypi/${encodeURIComponent(s.name.replace(/\[.*$/, ''))}/json`)
    if (!j) throw new PackageMissing(s.name)
    const v = (j.info as { version?: unknown } | undefined)?.version
    return typeof v === 'string' && /^[0-9][A-Za-z0-9.+!_-]*$/.test(v) ? pin(`${s.name}==${v}`, v) : null
  }
  if (s.kind === 'docker') {
    const d = await dockerDigest(s.name, s.version)
    return d ? pin(`${s.arg}@${d}`, d.slice(7, 19)) : null
  }
  const ref = s.version || 'HEAD'
  if (!/^[\w./-]+$/.test(ref) || ref.includes('..')) return null
  const sha = await githubCommit(s.name, ref, ask)
  if (!sha) return null
  const python = !/(^|[/\\])(npx|bunx)(\.(cmd|exe))?$/.test(command)
  const bare = s.version ? s.arg.replace(`${python ? '@' : '#'}${s.version}`, '') : s.arg
  // pip: …repo.git@<commit>#subdirectory=…, npm: …repo.git#<commit>
  const [address, fragment] = bare.split('#')
  return pin(python ? `${address}@${sha}${fragment ? `#${fragment}` : ''}` : `${bare}#${sha}`, sha.slice(0, 7))
}
