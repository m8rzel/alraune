// Pfad zur nativen Claude-Code-Binary für das Agent SDK.
//
// Das SDK sucht die Binary über import.meta.url. In der gepackten App liegt dieser Pfad in app.asar – einer
// Datei, kein Ordner –, deshalb scheitert spawn dort mit ENOTDIR. Die Binary liegt im plattformspezifischen
// Paket @anthropic-ai/claude-agent-sdk-<platform>-<arch>, das asarUnpack in electron-builder.yml nach
// app.asar.unpacked entpackt. Hier wird der entpackte Pfad gesetzt.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

/** Ersetzt den Ordner app.asar durch app.asar.unpacked (nur den ersten Treffer, nur als ganzes Pfadstück). */
export function toUnpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked')
}

/**
 * Pfad für options.pathToClaudeCodeExecutable, oder undefined (dann sucht das SDK selbst, das klappt außerhalb
 * der gepackten App). Gesetzt wird er nur, wenn die Auflösung in app.asar landet und die entpackte Datei existiert.
 */
export function claudeSdkExecutable(
  resolve: (id: string) => string = createRequire(import.meta.url).resolve,
  exists: (p: string) => boolean = existsSync
): string | undefined {
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`
  const bin = process.platform === 'win32' ? 'claude.exe' : 'claude'
  let resolved: string
  try {
    resolved = resolve(`${pkg}/${bin}`)
  } catch {
    return undefined
  }
  const unpacked = toUnpackedPath(resolved)
  if (unpacked === resolved) return undefined
  return exists(unpacked) ? unpacked : undefined
}
