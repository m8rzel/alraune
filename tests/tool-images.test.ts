// Images from tool results: parsers (Claude format, MCP format, Codex, OpenCode, Grok) and storage with limits.
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClaudeStreamParser } from '../src/main/harness/claude-code'
import { CodexJsonParser } from '../src/main/harness/codex'
import { GeminiStreamParser } from '../src/main/harness/gemini'
import { GrokStreamParser } from '../src/main/harness/grok'
import { OpenCodeEventParser } from '../src/main/harness/opencode'
import type { HarnessEvent } from '../src/main/harness/types'
import { imageFromDataUrl, toolOutputImages, toolOutputText } from '../src/main/harness/util'
import { TOOL_IMAGE_MAX_BYTES, decodeToolImage, saveToolImages, sniffImageType, toolImagesDir } from '../src/main/threads/tool-images'

// 1×1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]).toString('base64')
const resultOf = (ev: HarnessEvent[]) => ev.find((e) => e.type === 'tool_result') as Extract<HarnessEvent, { type: 'tool_result' }>

describe('detecting images in tool results', () => {
  it('Claude format in stream-json (MCP tool)', () => {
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

  it('without an image the event stays unchanged (no images field)', () => {
    const ev = new ClaudeStreamParser().parse({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } })
    expect(resultOf(ev)).toEqual({ type: 'tool_result', id: 'x', output: 'ok', isError: false })
  })

  it('MCP format {type:image, data, mimeType}, also as {content:[…]}', () => {
    const blocks = [{ type: 'text', text: 'a' }, { type: 'image', data: PNG, mimeType: 'image/png' }]
    expect(toolOutputImages(blocks)).toEqual([{ mediaType: 'image/png', data: PNG }])
    expect(toolOutputImages({ content: blocks })).toEqual([{ mediaType: 'image/png', data: PNG }])
    // Text never with base64
    expect(toolOutputText({ content: blocks })).toBe('a\n[Bild]')
    expect(toolOutputText({ x: { type: 'image', data: PNG } })).not.toContain(PNG)
  })

  it('Codex mcp_tool_call: image separate, no base64 in the text', () => {
    const p = new CodexJsonParser()
    const item = { id: 'item_9', type: 'mcp_tool_call', server: 'test', tool: 'screenshot', arguments: {}, status: 'completed', result: { content: [{ type: 'text', text: 'Foto' }, { type: 'image', data: PNG, mimeType: 'image/png' }] } }
    const ev = [...p.parse({ type: 'item.started', item: { ...item, status: 'in_progress', result: undefined } }), ...p.parse({ type: 'item.completed', item })]
    const r = resultOf(ev)
    expect(r.output).not.toContain(PNG)
    expect(r.output).toBe('Foto\n[Bild]')
    expect(r.images).toEqual([{ mediaType: 'image/png', data: PNG }])
  })

  it('OpenCode: file attachments with data: URL', () => {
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

  it('Grok (ACP): image content in tool_call_update', () => {
    const p = new GrokStreamParser()
    const ev = p.parse({ type: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: { type: 'image', data: PNG, mimeType: 'image/png' } }] })
    expect(resultOf(ev).images).toEqual([{ mediaType: 'image/png', data: PNG }])
  })
})

// Real output lines of the CLIs, rebuilt from the locally installed versions (source in each test):
// Codex 0.178.0 (exec --json), OpenCode 1.19.6 (server events), Gemini CLI 0.74.1 (--output-format stream-json),
// Grok Build 1.0.100 (--output-format streaming-json, ACP contents). Assumptions are stated with each case.
describe('output formats of the other CLIs (images)', () => {
  const line = (s: string): Record<string, any> => JSON.parse(s)

  it('Codex exec --json: mcp_tool_call with result.content (MCP blocks) and structured_content', () => {
    // Codex serializes the MCP blocks unchanged (rmcp: {type:'image', data, mimeType}); structured_content next to it
    const p = new CodexJsonParser()
    const started = `{"type":"item.started","item":{"id":"item_3","type":"mcp_tool_call","server":"playwright","tool":"browser_take_screenshot","arguments":{"fullPage":false},"result":null,"error":null,"status":"in_progress"}}`
    const done = `{"type":"item.completed","item":{"id":"item_3","type":"mcp_tool_call","server":"playwright","tool":"browser_take_screenshot","arguments":{"fullPage":false},"result":{"content":[{"type":"text","text":"Took the viewport screenshot"},{"type":"image","data":"${PNG}","mimeType":"image/png"}],"structured_content":null},"error":null,"status":"completed"}}`
    const ev = [...p.parse(line(started)), ...p.parse(line(done))]
    const r = resultOf(ev)
    expect(r.id).toBe('item_3')
    expect(r.output).toBe('Took the viewport screenshot\n[Bild]')
    expect(r.images).toEqual([{ mediaType: 'image/png', data: PNG }])
    // Failed call: no image, message as text
    const failed = `{"type":"item.completed","item":{"id":"item_4","type":"mcp_tool_call","server":"playwright","tool":"browser_take_screenshot","arguments":{},"result":null,"error":{"message":"tool call failed"},"status":"failed"}}`
    const f = resultOf(new CodexJsonParser().parse(line(failed)))
    expect(f).toMatchObject({ output: 'tool call failed', isError: true })
    expect(f.images).toBeUndefined()
  })

  it('OpenCode: MCP image and image resource (blob) as file attachments with data: URL', () => {
    // OpenCode converts MCP {type:'image'} into {type:'file', mime, url:'data:…;base64,…'} and resources with blob
    // (only pdf/gif/jpeg/png/webp, up to 10 MB) into {type:'file', mime, url, filename: uri}
    const p = new OpenCodeEventParser('ses_7')
    p.parse(line(`{"type":"message.updated","properties":{"info":{"id":"msg_b","sessionID":"ses_7","role":"assistant","time":{"created":1766000000000}}}}`))
    const ev = p.parse(
      line(
        `{"type":"message.part.updated","properties":{"part":{"id":"prt_9","sessionID":"ses_7","messageID":"msg_b","type":"tool","callID":"call_9","tool":"playwright_browser_take_screenshot","state":{"status":"completed","input":{},"output":"Took the viewport screenshot","title":"","metadata":{},"time":{"start":1766000000100,"end":1766000000900},"attachments":[{"id":"prt_10","sessionID":"ses_7","messageID":"msg_b","type":"file","mime":"image/png","url":"data:image/png;base64,${PNG}"},{"id":"prt_11","sessionID":"ses_7","messageID":"msg_b","type":"file","mime":"image/jpeg","url":"data:image/jpeg;base64,${JPEG}","filename":"screenshot://1"},{"id":"prt_12","sessionID":"ses_7","messageID":"msg_b","type":"file","mime":"application/pdf","url":"data:application/pdf;base64,JVBERi0=","filename":"file:///tmp/a.pdf"}]}}}}`
      )
    )
    const r = resultOf(ev)
    expect(r.output).toBe('Took the viewport screenshot')
    expect(r.images).toEqual([
      { mediaType: 'image/png', data: PNG },
      { mediaType: 'image/jpeg', data: JPEG }
    ])
  })

  it('Gemini CLI stream-json: tool_result.output is only display text – images do not arrive there', () => {
    // Gemini 0.74.1 writes output = resultDisplay (string); MCP images appear in it only as "[Image: image/png]".
    // Assumption: as long as Gemini does not output image data in stream-json, there is nothing to take over here.
    const p = new GeminiStreamParser()
    p.parse(line(`{"type":"tool_use","timestamp":"2026-12-18T10:00:00.000Z","tool_name":"browser_take_screenshot","tool_id":"browser_take_screenshot-1766-0","parameters":{}}`))
    const ev = p.parse(line(`{"type":"tool_result","timestamp":"2026-12-18T10:00:01.000Z","tool_id":"browser_take_screenshot-1766-0","status":"success","output":"Took the viewport screenshot\\n[Image: image/png]"}`))
    const r = resultOf(ev)
    expect(r).toEqual({ type: 'tool_result', id: 'browser_take_screenshot-1766-0', output: 'Took the viewport screenshot\n[Image: image/png]', isError: false })
    // Error: message, no image
    const err = resultOf(
      new GeminiStreamParser().parse(line(`{"type":"tool_result","timestamp":"2026-12-18T10:00:02.000Z","tool_id":"x-1","status":"error","error":{"type":"MCP_TOOL_ERROR","message":"Tool error"}}`))
    )
    expect(err).toMatchObject({ output: 'Tool error', isError: true })
    expect(err.images).toBeUndefined()
    // Should Gemini pass MCP blocks through in the future, the same detection applies as for the others
    const future = resultOf(new GeminiStreamParser().parse({ type: 'tool_result', tool_id: 'y', status: 'success', output: [{ type: 'image', data: PNG, mimeType: 'image/png' }] }))
    expect(future.images).toEqual([{ mediaType: 'image/png', data: PNG }])
  })

  it('Grok streaming-json: ACP content {type:content, content:{type:image,…}} next to text and diff', () => {
    const p = new GrokStreamParser()
    p.parse(line(`{"type":"tool_call","toolCallId":"call_5","title":"Screenshot","kind":"other","status":"in_progress","toolName":"mcp__playwright__browser_take_screenshot","rawInput":{},"content":[],"locations":[]}`))
    const ev = p.parse(
      line(
        `{"type":"tool_call_update","toolCallId":"call_5","status":"completed","content":[{"type":"content","content":{"type":"text","text":"Took the viewport screenshot"}},{"type":"content","content":{"type":"image","data":"${PNG}","mimeType":"image/png"}},{"type":"diff","path":"/Users/test/a.txt","oldText":"a","newText":"b"}],"rawOutput":null,"locations":[]}`
      )
    )
    const r = resultOf(ev)
    expect(r.output).toContain('Took the viewport screenshot')
    expect(r.output).not.toContain(PNG)
    expect(r.images).toEqual([{ mediaType: 'image/png', data: PNG }])
  })
})

describe('saving images', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'alraune-toolimg-'))

  it('recognizes allowed types by file header', () => {
    expect(sniffImageType(Buffer.from(PNG, 'base64'))).toBe('image/png')
    expect(sniffImageType(Buffer.from(JPEG, 'base64'))).toBe('image/jpeg')
    expect(sniffImageType(Buffer.from('GIF89a......'))).toBe('image/gif')
    expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
  })

  it('stores a PNG with a safe name in the thread folder, identical images only once', () => {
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

  it('tool ID and thread ID cannot leave the folder', () => {
    const base = dir()
    const d = toolImagesDir(base, '../../etc', '../x/..')
    expect(d.startsWith(join(base, 'tool-images'))).toBe(true)
    const r = saveToolImages(d, '../../../../evil/name', [{ mediaType: 'image/png', data: PNG }])
    expect(r.files[0].path.startsWith(d + '/')).toBe(true)
    expect(r.files[0].path).not.toContain('..')
  })

  it('type by file header, not by declaration (JPEG reported as png → .jpg)', () => {
    const r = saveToolImages(dir(), 't', [{ mediaType: 'image/png', data: JPEG }])
    expect(r.files[0].path.endsWith('.jpg')).toBe(true)
  })

  it('rejects SVG, wrong content, broken base64 and empty images', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')
    expect(decodeToolImage({ mediaType: 'image/svg+xml', data: svg })).toEqual({ error: expect.stringContaining('not allowed') })
    expect(decodeToolImage({ mediaType: 'image/png', data: svg })).toEqual({ error: 'not a PNG/JPEG/GIF/WebP' })
    expect(decodeToolImage({ mediaType: 'text/html', data: PNG })).toEqual({ error: expect.stringContaining('not allowed') })
    expect(decodeToolImage({ mediaType: 'image/png', data: 'ab$c' })).toEqual({ error: 'not valid Base64' })
    expect(decodeToolImage({ mediaType: 'image/png', data: '' })).toEqual({ error: 'empty image' })
    const d = dir()
    const r = saveToolImages(d, 't', [{ mediaType: 'image/png', data: svg }])
    expect(r.files).toEqual([])
    expect(existsSync(d) ? readdirSync(d) : []).toEqual([])
  })

  it('size limit: images that are too large are not saved', () => {
    const big = Buffer.alloc(TOOL_IMAGE_MAX_BYTES + 16)
    Buffer.from(PNG, 'base64').copy(big)
    const r = saveToolImages(dir(), 't', [{ mediaType: 'image/png', data: big.toString('base64') }])
    expect(r.files).toEqual([])
    expect(r.rejected).toEqual(['image too large'])
    // just below the limit works
    const ok = Buffer.alloc(TOOL_IMAGE_MAX_BYTES - 16)
    Buffer.from(PNG, 'base64').copy(ok)
    expect(saveToolImages(dir(), 't', [{ mediaType: 'image/png', data: ok.toString('base64') }]).files).toHaveLength(1)
  })

  it('at most 8 images per result', () => {
    const many = Array.from({ length: 12 }, () => ({ mediaType: 'image/png', data: PNG }))
    const r = saveToolImages(dir(), 't', many)
    expect(r.files).toHaveLength(8)
    expect(r.rejected).toEqual(['4 more images skipped'])
  })
})
