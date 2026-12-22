// Ergebnis-Dateien eines Laufs: was eine Harness im Arbeitsordner erzeugt hat (Bilder, PDFs, Renderings, Exporte …) und im
// Chat als Kachel erscheinen soll. Rein: Einordnung, Filter und das Erkennen von Pfaden im Antworttext.

export type ResultFileKind = 'image' | 'pdf' | 'text' | 'video' | 'audio' | 'model' | 'archive' | 'office' | 'other'

export interface ResultFile {
  /** Absoluter Pfad auf dem Gerät, auf dem der Lauf war */
  path: string
  kind: ResultFileKind
  size: number
  /** Zeitpunkt der letzten Änderung (ms) */
  mtime: number
}

/** Inhalt der Nachricht kind 'result_files' (meta) */
export interface ResultFilesMeta {
  files: ResultFile[]
  /** Arbeitsordner des Laufs (für relative Anzeige) */
  root: string | null
  /** Gerät, auf dem die Dateien liegen */
  device?: string
  /** Arbeitsort des Laufs, wenn nicht dieser Mac: 'ssh:<host>' (Pfade dann als ssh://<host>/…) */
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

/** Ordner, die nie Ergebnisse enthalten (Abhängigkeiten, Caches, Versionsverwaltung) */
export const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.venv', 'venv', 'env', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox',
  '.cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '.gradle', '.idea', '.vscode', 'Pods', 'DerivedData', '.expo', '.svelte-kit',
  'bower_components', '.terraform', '.leitstand-tmp', '.Trash', 'coverage'
])

const TEMP_NAME = /^(\.DS_Store|Thumbs\.db|desktop\.ini|~\$.*|\.~lock\..*|.*\.(tmp|temp|swp|swo|part|crdownload|lock|pyc|pyo|o|obj\.tmp|blend1|blend2)|.*~)$/i

/** Datei taugt grundsätzlich als Ergebnis (kein Temp-, Lock- oder Systemdatei, nicht in einem ausgeschlossenen Ordner) */
export function isResultCandidate(relPath: string): boolean {
  const parts = relPath.split(/[\\/]/).filter(Boolean)
  const name = parts.at(-1) ?? ''
  if (!name || TEMP_NAME.test(name)) return false
  if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) return false
  // Versteckte Ordner (außer den Artefakten von Alraune) und versteckte Dateien
  if (parts.some((p, i) => p.startsWith('.') && !(i === 0 && p === '.leitstand'))) return false
  return true
}

/** Ordner, in die nur Build-Werkzeuge schreiben: Xcode-Zwischenstände, Bundles, Projektdateien, geladene Pakete */
const BUILD_ONLY_SUFFIXES = ['noindex', 'build', 'app', 'framework', 'xcframework', 'bundle', 'appex', 'xctest', 'dSYM', 'xcarchive', 'xcresult', 'xcodeproj', 'xcworkspace', 'swiftmodule']
const BUILD_ONLY_NAMES = ['SourcePackages', 'CMakeFiles']
/** Dieselben Ordner (und die großen aus SKIP_DIRS) als Namensmuster für find am SSH-Ziel */
export const PRUNE_PATTERNS = ['node_modules', 'Pods', 'DerivedData', ...BUILD_ONLY_NAMES, ...BUILD_ONLY_SUFFIXES.map((x) => `*.${x}`), '.?*']
const BUILD_ONLY_DIR = new RegExp(`\\.(${BUILD_ONLY_SUFFIXES.join('|')})$|^(${BUILD_ONLY_NAMES.join('|')})$`, 'i')
/** Übliche Ausgabeordner: Dort liegen auch gewollte Ergebnisse (build/bericht.pdf, dist/app.zip) … */
const BUILD_DIR = /^(build|dist|target)$/i
/** … und fertige Pakete oder Auswertungen, die sonst als „other“ bzw. Text gelten */
const DELIVERABLE = new Set('apk aab ipa exe msi pkg deb rpm appimage whl jar csv tsv'.split(' '))
/** Endungen, die in build/dist/target als Ergebnis zählen */
export const BUILD_RESULT_EXT: string[] = [...Object.keys(EXT).filter((e) => EXT[e] !== 'text'), ...DELIVERABLE]

/**
 * Nebenprodukt eines Builds? Gilt nur für Dateien, die der Vergleich des Arbeitsordners findet. Was die Harness selbst
 * geschrieben oder angehängt hat, ist Absicht und bleibt.
 */
export function isBuildOutput(relPath: string): boolean {
  const dirs = relPath.split(/[\\/]/).filter(Boolean).slice(0, -1)
  if (dirs.some((d) => BUILD_ONLY_DIR.test(d))) return true
  // Gradle: build/intermediates und build/generated enthalten Kopien aller App-Bilder
  if (dirs.some((d, i) => /^build$/i.test(d) && /^(intermediates|generated)$/i.test(dirs[i + 1] ?? ''))) return true
  return dirs.some((d) => BUILD_DIR.test(d)) && !BUILD_RESULT_EXT.includes(extOf(relPath))
}

/**
 * In Git-Projekten zeigt der Reiter „Änderungen“ den Quelltext; als Kachel erscheinen dort nur Ergebnisse, die kein
 * Quelltext sind (Bilder, PDFs, Videos, 3D, Archive, Office). Ohne Git zählt jede neue oder geänderte Datei.
 */
export function showAsResult(path: string, inGitRepo: boolean): boolean {
  if (!inGitRepo) return true
  const k = kindOf(path)
  return k !== 'text' && k !== 'other'
}

export interface Snapshot {
  [relPath: string]: { mtime: number; size: number }
}

/** Neue oder geänderte Dateien zwischen zwei Schnappschüssen (relativ zum Arbeitsordner) */
export function changedSince(before: Snapshot, after: Snapshot): string[] {
  const out: string[] = []
  for (const [p, s] of Object.entries(after)) {
    const b = before[p]
    if (!b || b.mtime !== s.mtime || b.size !== s.size) out.push(p)
  }
  return out.sort()
}

// Pfade im Antworttext: absolut (/…, ~/…), in Backticks oder Markdown-Links, oder relativ mit Dateiendung (renders/a.png)
const ABS = /(?:^|[\s(`"'„“\[<])((?:~|\/)(?:[^\s`"'“”<>)\]|]|\\ )+\.[A-Za-z0-9]{1,8})(?=$|[\s`"'“”<>)\],;:!?]|\.(?:\s|$))/g
const REL = /(?:^|[\s(`"'„“\[<])((?:\.{1,2}\/)?[\w.\-][\w.\- ]*?(?:\/[\w.\- ]+)*\/[\w.\-]+\.[A-Za-z0-9]{1,8}|[\w\-][\w.\-]*\.[A-Za-z0-9]{1,8})(?=$|[\s`"'“”<>)\],;:!?]|\.(?:\s|$))/g

/** Mögliche Dateipfade aus einem Antworttext (ohne URLs), in Reihenfolge, ohne Doppelte */
export function pathsInText(text: string): string[] {
  const clean = text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ')
  const seen = new Set<string>()
  const out: string[] = []
  const add = (raw: string, marked = true) => {
    const p = raw.replace(/\\ /g, ' ').trim()
    if (!p || seen.has(p) || !extOf(p) || /^\d+(\.\d+)+$/.test(p)) return
    // Name ohne Ordner („z.B“, „v1.2“, „Node.js“): nur mit bekannter Endung, und Quelltext-Endungen nur, wenn markiert (`…`, Link)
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

/** Pfad für die Anzeige: relativ zum Arbeitsordner, sonst mit ~ statt Benutzerordner */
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

/** „Öffnen“ mit der Standard-App nur für Dokumente, Bilder und Medien – nie Programme, Skripte oder Bundles */
const OPENABLE_RESULT_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'svg', 'bmp', 'tif', 'tiff', 'avif', 'psd', 'exr', 'hdr', 'pdf', 'txt', 'md', 'csv', 'tsv', 'json', 'log', 'rtf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'key', 'pages', 'numbers', 'odt', 'ods', 'odp', 'mp3', 'm4a', 'wav', 'aac', 'flac', 'aiff', 'mp4', 'mov', 'm4v', 'webm', 'blend', 'glb', 'gltf', 'obj', 'fbx', 'stl', '3mf', 'usdz', 'zip'])

export function isOpenable(path: string): boolean {
  return OPENABLE_RESULT_EXT.has(extOf(path))
}

/** Arbeitsort auf diesem Rechner ('local' oder leer; SSH/Docker/Cloud nicht) */
export function isLocal(location: string | null | undefined): boolean {
  return !location || location === 'local' || location.startsWith('local:')
}
