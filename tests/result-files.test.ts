// Ergebnis-Dateien: Einordnung, Filter (Abhängigkeiten, Temp, Git-Quelltext), Differenz, Pfade im Antworttext und Zugriff.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { getRepo, initContext } from '../src/main/context'
import { attachFiles, collectResultFiles, forgetAccessCache, isRotatedJpeg, mayAccess, openTarget, takeSnapshot, thumbnail } from '../src/main/threads/result-files'
import { describe, expect, it } from 'vitest'
import { changedSince, displayPath, formatSize, isBuildOutput, isResultCandidate, kindOf, pathsInText, showAsResult } from '../src/shared/result-files'

describe('Ergebnis-Dateien', () => {
  it('ordnet nach Endung ein', () => {
    expect(kindOf('/a/render.PNG')).toBe('image')
    expect(kindOf('x/szene.blend')).toBe('model')
    expect(kindOf('bericht.pdf')).toBe('pdf')
    expect(kindOf('daten.csv')).toBe('text')
    expect(kindOf('ohne')).toBe('other')
  })

  it('filtert Abhängigkeiten, Caches, versteckte und temporäre Dateien', () => {
    expect(isResultCandidate('renders/frame_001.png')).toBe(true)
    expect(isResultCandidate('node_modules/x/logo.png')).toBe(false)
    expect(isResultCandidate('a/__pycache__/m.pyc')).toBe(false)
    expect(isResultCandidate('.git/index')).toBe(false)
    expect(isResultCandidate('szene.blend1')).toBe(false)
    expect(isResultCandidate('.DS_Store')).toBe(false)
    expect(isResultCandidate('~$bericht.docx')).toBe(false)
    expect(isResultCandidate('.hidden/x.png')).toBe(false)
    expect(isResultCandidate('.leitstand/artifacts/bericht.html')).toBe(true)
  })

  it('erkennt Nebenprodukte eines Builds, nicht aber gewollte Ergebnisse', () => {
    expect(isBuildOutput('ios/build/Build/Intermediates.noindex/A.build/all-product-headers.yaml')).toBe(true)
    expect(isBuildOutput('ios/build/Build/Products/Release-iphonesimulator/A.app/AppIcon60x60@2x.png')).toBe(true)
    expect(isBuildOutput('dd/SourcePackages/checkouts/lib/logo.png')).toBe(true)
    expect(isBuildOutput('ios/A.xcodeproj/project.pbxproj')).toBe(true)
    expect(isBuildOutput('dist/assets/index-abc.js')).toBe(true)
    expect(isBuildOutput('build/bericht.pdf')).toBe(false)
    expect(isBuildOutput('dist/app.zip')).toBe(false)
    expect(isBuildOutput('android/app/build/outputs/apk/release/app-release.apk')).toBe(false)
    expect(isBuildOutput('build/auswertung.csv')).toBe(false)
    expect(isBuildOutput('android/app/build/intermediates/res/icon.png')).toBe(true)
    expect(isBuildOutput('bericht.html')).toBe(false)
    expect(isBuildOutput('building/plan.md')).toBe(false)
    expect(isBuildOutput('build')).toBe(false)
  })

  it('in Git-Projekten nur Ergebnisse, kein Quelltext', () => {
    expect(showAsResult('src/app.ts', true)).toBe(false)
    expect(showAsResult('docs/shot.png', true)).toBe(true)
    expect(showAsResult('src/app.ts', false)).toBe(true)
  })

  it('findet neue und geänderte Dateien', () => {
    const before = { 'a.png': { mtime: 1, size: 10 }, 'b.txt': { mtime: 1, size: 5 } }
    const after = { 'a.png': { mtime: 1, size: 10 }, 'b.txt': { mtime: 2, size: 5 }, 'c.pdf': { mtime: 3, size: 1 } }
    expect(changedSince(before, after)).toEqual(['b.txt', 'c.pdf'])
  })

  it('erkennt Pfade im Text, nicht aber URLs, Versionen oder Wörter mit Punkt', () => {
    const t = [
      'Fertig! Die Renders liegen unter `/Users/x/Projekte/szene/renders/frame_001.png` und ~/Desktop/Ergebnis.pdf.',
      'Außerdem: renders/frame_002.png, die Szene `szene.blend` und [Bericht](./bericht.md).',
      'Siehe https://example.com/a/b.png – Version 1.2.3, z.B. Node.js.'
    ].join('\n')
    expect(pathsInText(t)).toEqual(['/Users/x/Projekte/szene/renders/frame_001.png', '~/Desktop/Ergebnis.pdf', 'renders/frame_002.png', 'szene.blend', './bericht.md'])
  })

  it('zeigt Pfade relativ und Größen lesbar', () => {
    expect(displayPath('/w/renders/a.png', '/w')).toBe('renders/a.png')
    expect(displayPath('/Users/x/Desktop/a.png', '/w', '/Users/x')).toBe('~/Desktop/a.png')
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(1536)).toBe('1,5 KB')
    expect(formatSize(25 * 1024 * 1024)).toBe('25 MB')
  })
})

// Zugriff aus der Oberfläche: nur Dateien unter Projektordnern, nichts Verstecktes, „Öffnen“ prüft das echte Ziel

describe('Ergebnis-Dateien: Zugriff', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'leitstand-rf-')))
  initContext({ dataDir: join(base, 'data'), deviceName: 'Test' })
  const proj = join(base, 'projekt')
  mkdirSync(join(proj, '.geheim'), { recursive: true })
  writeFileSync(join(proj, 'bild.png'), 'x')
  writeFileSync(join(proj, 'start.command'), '#!/bin/sh\n')
  writeFileSync(join(proj, '.geheim', 'key.png'), 'x')
  symlinkSync(join(proj, 'start.command'), join(proj, 'falsch.png'))
  writeFileSync(join(base, 'draussen.png'), 'x')
  getRepo().createProject({ name: 'P', path: proj })

  it('zeigt nach einem Build ohne Git nur gewollte Dateien', async () => {
    const root = join(proj, 'app')
    const put = (p: string) => {
      mkdirSync(dirname(join(root, p)), { recursive: true })
      writeFileSync(join(root, p), 'x')
    }
    put('App.tsx')
    const before = await takeSnapshot(root)
    for (let i = 0; i < 300; i++) put(`ios/build/Build/Intermediates.noindex/A.build/Objects/f${i}.yaml`)
    put('ios/build/Build/Products/Release/A.app/icon.png')
    put('ios/build/info.plist')
    put('ios/Pods/Headers/a.h')
    put('node_modules/x/logo.png')
    put('build/bericht.pdf')
    put('notizen.md')
    put('dist/index.html')
    put('build/selbst.md')
    forgetAccessCache()
    // build/selbst.md hat die Harness selbst geschrieben, dist/index.html nur ein Build-Werkzeug
    const files = await collectResultFiles(root, before, ['build/selbst.md'], new Set())
    expect(files.map((f) => relative(root, f.path))).toEqual(['build/bericht.pdf', 'build/selbst.md', 'notizen.md'])
  })

  it('erlaubt Dateien im Projekt, nicht außerhalb oder versteckt', () => {
    expect(mayAccess(join(proj, 'bild.png'))).toBe(true)
    expect(mayAccess(join(base, 'draussen.png'))).toBe(false)
    expect(mayAccess(join(proj, '.geheim', 'key.png'))).toBe(false)
    expect(mayAccess('/etc/hosts')).toBe(false)
  })

  it('öffnet nie ein Programm, auch nicht über einen Symlink mit Bild-Endung', () => {
    expect(openTarget(join(proj, 'bild.png'))).toBe(join(proj, 'bild.png'))
    expect(openTarget(join(proj, 'start.command'))).toBeNull()
    expect(openTarget(join(proj, 'falsch.png'))).toBeNull()
  })

  it('hängt keine versteckten Dateien oder Symlinks an', () => {
    const r = attachFiles(proj, ['bild.png', '.geheim/key.png', 'falsch.png', 'fehlt.png'])
    expect(r.files.map((f) => f.path)).toEqual([join(proj, 'bild.png')])
    expect(r.missing).toEqual(['.geheim/key.png', 'falsch.png', 'fehlt.png'])
  })

  it('Bilder bekommen auch ohne Quick Look eine Vorschau', async () => {
    const small = Buffer.from('klein')
    // verkleinert und zwischengespeichert
    expect(await thumbnail(join(proj, 'bild.png'), 480, () => small)).toBe(`data:image/png;base64,${small.toString('base64')}`)
    expect(await thumbnail(join(proj, 'bild.png'), 480, () => null)).toBe(`data:image/png;base64,${small.toString('base64')}`)
    // nicht verkleinerbar: unverändert
    expect(await thumbnail(join(proj, 'bild.png'), 200, () => null)).toBe(`data:image/png;base64,${Buffer.from('x').toString('base64')}`)
    writeFileSync(join(proj, 'anim.webp'), 'w')
    expect(await thumbnail(join(proj, 'anim.webp'), 480, () => small)).toBe(`data:image/webp;base64,${Buffer.from('w').toString('base64')}`)
  })

  it('erkennt gedrehte Fotos und lässt sie unverändert', async () => {
    const jpeg = (orientation: number) =>
      Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 34, ...Buffer.from('Exif\0\0MM\0*', 'latin1'), 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0, 0xff, 0xda])
    expect(isRotatedJpeg(jpeg(6))).toBe(true)
    expect(isRotatedJpeg(jpeg(1))).toBe(false)
    expect(isRotatedJpeg(Buffer.from('x'))).toBe(false)
    writeFileSync(join(proj, 'foto.jpg'), jpeg(6))
    expect(await thumbnail(join(proj, 'foto.jpg'), 480, () => Buffer.from('falsch'))).toBe(`data:image/jpeg;base64,${jpeg(6).toString('base64')}`)
  })
})
