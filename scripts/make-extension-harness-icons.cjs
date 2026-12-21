// Erzeugt extensions/chrome/harness-icons.js aus src/renderer/src/lib/brand-icons.ts (Logos der Harnesses fürs Popup).
// Aufruf nach einer Änderung an brand-icons.ts oder HARNESS_LABELS:  node scripts/make-extension-harness-icons.cjs
// tests/extension-popup.test.ts prüft, dass beide Dateien übereinstimmen.
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const repo = join(__dirname, '..')
const icons = readFileSync(join(repo, 'src/renderer/src/lib/brand-icons.ts'), 'utf8')
const types = readFileSync(join(repo, 'src/shared/types.ts'), 'utf8')
const labelsBlock = /HARNESS_LABELS: Record<HarnessId, string> = \{([\s\S]*?)\n\}/.exec(types)[1]
const labels = [...labelsBlock.matchAll(/^\s*'?([\w-]+)'?: '([^']+)'/gm)].map((m) => [m[1], m[2]])
let out =
  '// Logos der Harnesses für das Popup – erzeugt mit scripts/make-extension-harness-icons.cjs aus\n' +
  '// src/renderer/src/lib/brand-icons.ts (Quellen und Lizenzen dort und in docs/MARKEN.md). Nicht von Hand ändern.\n' +
  '// Fester Text, keine Daten von außen. Schlüssel: Anzeigename, wie Alraune ihn in den Sitzungen schickt.\nexport const HARNESS_ICONS = {\n'
for (const [id, label] of labels) {
  const line = icons.split('\n').find((l) => l.trimStart().startsWith(JSON.stringify(id) + ':'))
  if (!line) continue
  const kind = /kind: '(\w+)'/.exec(line)[1]
  const hex = /hex: "([^"]+)"/.exec(line)[1]
  const inner = /inner: ("(?:[^"\\]|\\.)*")/.exec(line)[1]
  out += `  ${JSON.stringify(label)}: { id: ${JSON.stringify(id)}, mono: ${kind === 'mono'}, hex: ${JSON.stringify(hex)}, evenodd: ${line.includes('@lobehub')}, inner: ${inner} },\n`
}
out += '}\n'
writeFileSync(join(repo, 'extensions/chrome/harness-icons.js'), out)
console.log(`${labels.length} Harnesses → extensions/chrome/harness-icons.js`)
