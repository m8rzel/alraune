// Bilder aus Werkzeug-Ergebnissen: Parser (Claude-Format, MCP-Format, Codex, OpenCode, Grok) und Ablage mit Grenzen.
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClaudeStreamParser } from '../src/main/harness/claude-code'
import { CodexJsonParser } from '../src/main/harness/codex'
import { GrokStreamParser } from '../src/main/harness/grok'
import { OpenCodeEventParser } from '../src/main/harness/opencode'
import type { HarnessEvent } from '../src/main/harness/types'
import { imageFromDataUrl, toolOutputImages, toolOutputText } from '../src/main/harness/util'
import { TOOL_IMAGE_MAX_BYTES, decodeToolImage, saveToolImages, sniffImageType, toolImagesDir } from '../src/main/threads/tool-images'

// 1×1-PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]).toString('base64')
const resultOf = (ev: HarnessEvent[]) => ev.find((e) => e.type === 'tool_result') as Extract<HarnessEvent, { type: 'tool_result' }>

describe('Bilder in Werkzeug-Ergebnissen erkennen', () => {
  it('Claude-Format im stream-json (MCP-Werkzeug)', () => {
    const p = new ClaudeStreamParser()
    const ev = p.parse({
      type: 'user',
      parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Foto' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }] }
    })
    const r = resultOf(ev)
    expect(r.output).toBe('Foto\n[Bild]')
    expect(r.images).toEqual([{ mediaType: 'image/png', data: PNG }])
  })

  it('ohne Bild bleibt das Event unverändert (kein images-Feld)', () => {
    const ev = new ClaudeStreamParser().parse({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } })
    expect(resultOf(ev)).toEqual({ type: 'tool_result', id: 'x', output: 'ok', isError: false })
  })

  it('MCP-Format {type:image, data, mimeType}, auch als {content:[…]}', () => {
    const blocks = [{ type: 'text', text: 'a' }, { type: 'image', data: PNG, mimeType: 'image/png' }]
    expect(toolOutputImages(blocks)).toEqual([{ mediaType: 'image/png', data: PNG }])
    expect(toolOutputImages({ content: blocks })).toEqual([{ mediaType: 'image/png', data: PNG }])
    // Text nie mit Base64
    expect(toolOutputText({ content: blocks })).toBe('a\n[Bild]')
    expect(toolOutputText({ x: { type: 'image', data: PNG } })).not.toContain(PNG)
  })

  it('Codex mcp_tool_call: Bild getrennt, kein Base64 im Text', () => {
    const p = new CodexJsonParser()
    const item = { id: 'item_9', type: 'mcp_tool_call', server: 'test', tool: 'screenshot', arguments: {}, status: 'completed', result: { content: [{ type: 'text', text: 'Foto' }, { type: 'image', data: PNG, mimeType: 'image/png' }] } }
    const ev = [...p.parse({ type: 'item.started', item: { ...item, status: 'in_progress', result: undefined } }), ...p.parse({ type: 'item.completed', item })]
    const r = resultOf(ev)
    expect(r.output).not.toContain(PNG)
    expect(r.output).toBe('Foto\n[Bild]')
    expect(r.images).toEqual([{ mediaType: 'image/png', data: PNG }])
  })

  it('OpenCode: Datei-Anhänge mit data:-URL', () => {
    const p = new OpenCodeEventParser('ses_1')
    p.parse({ type: 'message.updated', properties: { info: { id: 'msg_a', sessionID: 'ses_1', role: 'assistant' } } })
    const ev = p.parse({
      type: 'message.part.updated',
      properties: {
        part: {
          id: 'prt_1', messageID: 'msg_a', sessionID: 'ses_1', type: 'tool', callID: 'call_1', tool: 'test_screenshot',
          state: { status: 'completed', input: {}, output: 'Foto', attachments: [{ type: 'file', mime: 'image/png', url: `data:image/png;base64,${PNG}` }, { type: 'file', mime: 'text/plain', url: 'data:text/plain;base64,aGk=' }] }
        }
      }
    })
    expect(resultOf(ev).images).toEqual([{ mediaType: 'image/png', data: PNG }])
    expect(imageFromDataUrl('https://example.invalid/a.png')).toBeNull()
  })

  it('Grok (ACP): Bild-Inhalt im tool_call_update', () => {
    const p = new GrokStreamParser()
    const ev = p.parse({ type: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: { type: 'image', data: PNG, mimeType: 'image/png' } }] })
    expect(resultOf(ev).images).toEqual([{ mediaType: 'image/png', data: PNG }])
  })
})

describe('Bilder speichern', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'alraune-toolimg-'))

  it('erkennt erlaubte Typen am Dateikopf', () => {
    expect(sniffImageType(Buffer.from(PNG, 'base64'))).toBe('image/png')
    expect(sniffImageType(Buffer.from(JPEG, 'base64'))).toBe('image/jpeg')
    expect(sniffImageType(Buffer.from('GIF89a......'))).toBe('image/gif')
    expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
  })

  it('legt ein PNG mit sicherem Namen im Thread-Ordner ab, gleiche Bilder nur einmal', () => {
    const d = toolImagesDir(dir(), 'prj_1', 'thr_1')
    const a = saveToolImages(d, 'toolu_1', [{ mediaType: 'image/png', data: PNG }])
    expect(a.rejected).toEqual([])
    expect(a.files).toHaveLength(1)
    expect(a.files[0]).toMatchObject({ kind: 'image', size: Buffer.from(PNG, 'base64').length })
    expect(a.files[0].path.startsWith(d)).toBe(true)
    expect(a.files[0].path).toMatch(/\/bild-toolu_1-1-[0-9a-f]{12}\.png$/)
    expect(readFileSync(a.files[0].path).equals(Buffer.from(PNG, 'base64'))).toBe(true)
    expect(statSync(a.files[0].path).mode & 0o777).toBe(0o600)
    saveToolImages(d, 'toolu_1', [{ mediaType: 'image/png', data: PNG }])
    expect(readdirSync(d)).toHaveLength(1)
  })

  it('Werkzeug-ID und Thread-ID können den Ordner nicht verlassen', () => {
    const base = dir()
    const d = toolImagesDir(base, '../../etc', '../x/..')
    expect(d.startsWith(join(base, 'tool-images'))).toBe(true)
    const r = saveToolImages(d, '../../../../evil/name', [{ mediaType: 'image/png', data: PNG }])
    expect(r.files[0].path.startsWith(d + '/')).toBe(true)
    expect(r.files[0].path).not.toContain('..')
  })

  it('Typ nach Dateikopf, nicht nach Angabe (JPEG als png gemeldet → .jpg)', () => {
    const r = saveToolImages(dir(), 't', [{ mediaType: 'image/png', data: JPEG }])
    expect(r.files[0].path.endsWith('.jpg')).toBe(true)
  })

  it('lehnt SVG, falschen Inhalt, kaputtes Base64 und leere Bilder ab', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')
    expect(decodeToolImage({ mediaType: 'image/svg+xml', data: svg })).toEqual({ error: expect.stringContaining('nicht erlaubt') })
    expect(decodeToolImage({ mediaType: 'image/png', data: svg })).toEqual({ error: 'kein PNG/JPEG/GIF/WebP' })
    expect(decodeToolImage({ mediaType: 'text/html', data: PNG })).toEqual({ error: expect.stringContaining('nicht erlaubt') })
    expect(decodeToolImage({ mediaType: 'image/png', data: 'ab$c' })).toEqual({ error: 'kein gültiges Base64' })
    expect(decodeToolImage({ mediaType: 'image/png', data: '' })).toEqual({ error: 'leeres Bild' })
    const d = dir()
    const r = saveToolImages(d, 't', [{ mediaType: 'image/png', data: svg }])
    expect(r.files).toEqual([])
    expect(existsSync(d) ? readdirSync(d) : []).toEqual([])
  })

  it('Größenlimit: zu große Bilder werden nicht gespeichert', () => {
    const big = Buffer.alloc(TOOL_IMAGE_MAX_BYTES + 16)
    Buffer.from(PNG, 'base64').copy(big)
    const r = saveToolImages(dir(), 't', [{ mediaType: 'image/png', data: big.toString('base64') }])
    expect(r.files).toEqual([])
    expect(r.rejected).toEqual(['Bild zu groß'])
    // knapp unter der Grenze geht
    const ok = Buffer.alloc(TOOL_IMAGE_MAX_BYTES - 16)
    Buffer.from(PNG, 'base64').copy(ok)
    expect(saveToolImages(dir(), 't', [{ mediaType: 'image/png', data: ok.toString('base64') }]).files).toHaveLength(1)
  })

  it('höchstens 8 Bilder je Ergebnis', () => {
    const many = Array.from({ length: 12 }, () => ({ mediaType: 'image/png', data: PNG }))
    const r = saveToolImages(dir(), 't', many)
    expect(r.files).toHaveLength(8)
    expect(r.rejected).toEqual(['4 weitere Bilder ausgelassen'])
  })
})
