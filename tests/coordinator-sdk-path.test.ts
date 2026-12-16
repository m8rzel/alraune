import { describe, expect, it } from 'vitest'
import { claudeSdkExecutable, toUnpackedPath } from '../src/main/coordinator/sdk-path'

describe('Pfad der SDK-Binary in der gepackten App', () => {
  it('ersetzt app.asar durch app.asar.unpacked', () => {
    expect(toUnpackedPath('/A/Leitstand.app/Contents/Resources/app.asar/node_modules/x/claude')).toBe(
      '/A/Leitstand.app/Contents/Resources/app.asar.unpacked/node_modules/x/claude'
    )
    // schon entpackt oder kein asar: unverändert
    expect(toUnpackedPath('/R/app.asar.unpacked/node_modules/x/claude')).toBe('/R/app.asar.unpacked/node_modules/x/claude')
    expect(toUnpackedPath('/repo/node_modules/x/claude')).toBe('/repo/node_modules/x/claude')
  })

  it('setzt den Pfad nur in der gepackten App und nur, wenn die Datei existiert', () => {
    const packed = (id: string) => `/R/app.asar/node_modules/${id}`
    expect(claudeSdkExecutable(packed, () => true)).toMatch(/\/R\/app\.asar\.unpacked\/node_modules\/@anthropic-ai\/claude-agent-sdk-.+\/claude/)
    expect(claudeSdkExecutable(packed, () => false)).toBeUndefined()
    expect(claudeSdkExecutable((id) => `/repo/node_modules/${id}`, () => true)).toBeUndefined()
    expect(claudeSdkExecutable(() => { throw new Error('fehlt') }, () => true)).toBeUndefined()
  })
})
