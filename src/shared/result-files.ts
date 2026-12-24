// Result files of a run: what a harness created in the working folder (images, PDFs, renderings, exports …) and should
// appear as a tile in the chat. Pure: classification, filters and detecting paths in the answer text.

export type ResultFileKind = 'image' | 'pdf' | 'text' | 'video' | 'audio' | 'model' | 'archive' | 'office' | 'other'

export interface ResultFile {
  /** Absolute path on the device where the run took place */
  path: string
  kind: ResultFileKind
  size: number
  /** Time of the last modification (ms) */
  mtime: number
  /** Attached images and videos are copies in the data folder; this is where the harness had the file */
  source?: string
}

/** Content of the message kind 'result_files' (meta) */
export interface ResultFilesMeta {
  files: ResultFile[]
  /** Attached on purpose by the harness (result_attach): images and videos are shown large */
  attached?: boolean
  /** Working folder of the run (for relative display) */
  root: string | null
  /** Device on which the files are located */
  device?: string
  /** Working location of the run if not this Mac: 'ssh:<host>' (paths then as ssh://<host>/…) */
  location?: string
}

const EXT: Record<string, ResultFileKind> = {}
const put = (kind: ResultFileKind, list: string) => list.split(' ').forEach((e) => (EXT[e] = kind))
put('image', 'png jpg jpeg gif webp bmp tif tiff heic heif svg avif exr hdr psd')
put('pdf', 'pdf')
put('text', 'txt md markdown csv tsv json jsonl yaml yml xml html htm css js mjs cjs ts tsx jsx py rb go rs java kt swift c h cpp hpp cs php sh zsh sql toml ini cfg log tex rtf srt vtt')
put('video', 'mp4 mov m4v webm mkv avi')
put('audio', 'mp3 wav m4a aac flac ogg opus aiff aif')
put('model', 'blend glb gltf obj fbx stl 3mf usdz usd usda usdc ply dae step stp iges igs 3ds')
put('archive', 'zip tar gz tgz bz2 xz 7z rar dmg')
put('office', 'docx doc xlsx xls pptx ppt odt ods odp pages numbers key')

export function extOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ''
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

export function kindOf(path: string): ResultFileKind {
  return EXT[extOf(path)] ?? 'other'
}

/** Images and videos: shown directly in the chat when attached */
export const isMedia = (f: Pick<ResultFile, 'kind'>): boolean => f.kind === 'image' || f.kind === 'video'

const PLAYABLE_EXT = new Set(['mp4', 'm4v', 'mov', 'webm', 'mp3', 'm4a', 'wav', 'ogg'])
/** Formats the built-in player can handle; others open in the default app */
export const isPlayable = (path: string): boolean => PLAYABLE_EXT.has(extOf(path))

/** Address of a video or audio file for the player (src/main/ipc/attachments.ts) */
export function mediaUrl(path: string, mtime = 0): string {
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(path))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `leitstand-attachment://media/${b64}/${mtime}`
}

/** All paths a file is known by: where it is and, for a copy, where it came from */
export const pathsOf = (f: ResultFile): string[] => (f.source ? [f.path, f.source] : [f.path])

/** Folders that never contain results (dependencies, caches, version control) */
export const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.venv', 'venv', 'env', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox',
  '.cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '.gradle', '.idea', '.vscode', 'Pods', 'DerivedData', '.expo', '.svelte-kit',
  'bower_components', '.terraform', '.leitstand-tmp', '.Trash', 'coverage'
])

const TEMP_NAME = /^(\.DS_Store|Thumbs\.db|desktop\.ini|~\$.*|\.~lock\..*|.*\.(tmp|temp|swp|swo|part|crdownload|lock|pyc|pyo|o|obj\.tmp|blend1|blend2)|.*~)$/i

/** File is basically suitable as a result (not a temp, lock or system file, not in an excluded folder) */
export function isResultCandidate(relPath: string): boolean {
  const parts = relPath.split(/[\\/]/).filter(Boolean)
  const name = parts.at(-1) ?? ''
  if (!name || TEMP_NAME.test(name)) return false
  if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) return false
  // Hidden folders (except Alraune's artifacts) and hidden files
  if (parts.some((p, i) => p.startsWith('.') && !(i === 0 && p === '.leitstand'))) return false
  return true
}

/** Folders only build tools write to: Xcode intermediates, bundles, project files, downloaded packages */
const BUILD_ONLY_SUFFIXES = ['noindex', 'build', 'app', 'framework', 'xcframework', 'bundle', 'appex', 'xctest', 'dSYM', 'xcarchive', 'xcresult', 'xcodeproj', 'xcworkspace', 'swiftmodule']
const BUILD_ONLY_NAMES = ['SourcePackages', 'CMakeFiles']
/** The same folders (and the large ones from SKIP_DIRS) as name patterns for find on the SSH target */
export const PRUNE_PATTERNS = ['node_modules', 'Pods', 'DerivedData', ...BUILD_ONLY_NAMES, ...BUILD_ONLY_SUFFIXES.map((x) => `*.${x}`), '.?*']
const BUILD_ONLY_DIR = new RegExp(`\\.(${BUILD_ONLY_SUFFIXES.join('|')})$|^(${BUILD_ONLY_NAMES.join('|')})$`, 'i')
/** Usual output folders: intended results live there too (build/bericht.pdf, dist/app.zip) … */
const BUILD_DIR = /^(build|dist|target)$/i
/** … and finished packages or reports that would otherwise count as "other" or text */
const DELIVERABLE = new Set('apk aab ipa exe msi pkg deb rpm appimage whl jar csv tsv'.split(' '))
/** Extensions that count as a result in build/dist/target */
export const BUILD_RESULT_EXT: string[] = [...Object.keys(EXT).filter((e) => EXT[e] !== 'text'), ...DELIVERABLE]

/**
 * By-product of a build? Applies only to files found by comparing the working folder. Whatever the harness itself
 * wrote or attached is intentional and stays.
 */
export function isBuildOutput(relPath: string): boolean {
  const dirs = relPath.split(/[\\/]/).filter(Boolean).slice(0, -1)
  if (dirs.some((d) => BUILD_ONLY_DIR.test(d))) return true
  // Gradle: build/intermediates and build/generated contain copies of all app images
  if (dirs.some((d, i) => /^build$/i.test(d) && /^(intermediates|generated)$/i.test(dirs[i + 1] ?? ''))) return true
  return dirs.some((d) => BUILD_DIR.test(d)) && !BUILD_RESULT_EXT.includes(extOf(relPath))
}

/**
 * In Git projects the "Changes" tab shows the source code; only results that are not source code appear there as
 * tiles (images, PDFs, videos, 3D, archives, Office). Without Git every new or changed file counts.
 */
export function showAsResult(path: string, inGitRepo: boolean): boolean {
  if (!inGitRepo) return true
  const k = kindOf(path)
  return k !== 'text' && k !== 'other'
}

export interface Snapshot {
  [relPath: string]: { mtime: number; size: number }
}

/** New or changed files between two snapshots (relative to the working folder) */
export function changedSince(before: Snapshot, after: Snapshot): string[] {
  const out: string[] = []
  for (const [p, s] of Object.entries(after)) {
    const b = before[p]
    if (!b || b.mtime !== s.mtime || b.size !== s.size) out.push(p)
  }
  return out.sort()
}

// Paths in the answer text: absolute (/…, ~/…), in backticks or Markdown links, or relative with a file extension (renders/a.png)
const ABS = /(?:^|[\s(`"'„“\[<])((?:~|\/)(?:[^\s`"'“”<>)\]|]|\\ )+\.[A-Za-z0-9]{1,8})(?=$|[\s`"'“”<>)\],;:!?]|\.(?:\s|$))/g
const REL = /(?:^|[\s(`"'„“\[<])((?:\.{1,2}\/)?[\w.\-][\w.\- ]*?(?:\/[\w.\- ]+)*\/[\w.\-]+\.[A-Za-z0-9]{1,8}|[\w\-][\w.\-]*\.[A-Za-z0-9]{1,8})(?=$|[\s`"'“”<>)\],;:!?]|\.(?:\s|$))/g

/** Possible file paths from an answer text (without URLs), in order, without duplicates */
export function pathsInText(text: string): string[] {
  const clean = text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ')
  const seen = new Set<string>()
  const out: string[] = []
  const add = (raw: string, marked = true) => {
    const p = raw.replace(/\\ /g, ' ').trim()
    if (!p || seen.has(p) || !extOf(p) || /^\d+(\.\d+)+$/.test(p)) return
    // Name without folder ("z.B", "v1.2", "Node.js"): only with a known extension, and source extensions only when marked (`…`, link)
    if (!p.includes('/')) {
      const k = EXT[extOf(p)]
      if (!k || (!marked && (k === 'text' || k === 'other'))) return
    }
    seen.add(p)
    out.push(p)
  }
  for (const m of clean.matchAll(ABS)) add(m[1])
  for (const m of clean.matchAll(REL)) {
    if (m[1].startsWith('/') || m[1].startsWith('~')) continue
    const before = m[0].slice(0, m[0].length - m[1].length).trim()
    add(m[1], /[`"'„“\[(<]$/.test(before))
  }
  return out
}

/** Path for display: relative to the working folder, otherwise with ~ instead of the home folder */
export function displayPath(path: string, root: string | null, home?: string): string {
  if (root && (path === root || path.startsWith(root.endsWith('/') ? root : root + '/'))) return path.slice(root.length).replace(/^\/+/, '') || path
  if (home && path.startsWith(home + '/')) return '~' + path.slice(home.length)
  return path
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v < 10 ? v.toFixed(1).replace('.', ',') : Math.round(v)} ${units[i]}`
}

/** "Open" with the default app only for documents, images and media – never programs, scripts or bundles */
const OPENABLE_RESULT_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'svg', 'bmp', 'tif', 'tiff', 'avif', 'psd', 'exr', 'hdr', 'pdf', 'txt', 'md', 'csv', 'tsv', 'json', 'log', 'rtf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'key', 'pages', 'numbers', 'odt', 'ods', 'odp', 'mp3', 'm4a', 'wav', 'aac', 'flac', 'aiff', 'mp4', 'mov', 'm4v', 'webm', 'blend', 'glb', 'gltf', 'obj', 'fbx', 'stl', '3mf', 'usdz', 'zip'])

export function isOpenable(path: string): boolean {
  return OPENABLE_RESULT_EXT.has(extOf(path))
}

/** Working location on this computer ('local' or empty; not SSH/Docker/cloud) */
export function isLocal(location: string | null | undefined): boolean {
  return !location || location === 'local' || location.startsWith('local:')
}
