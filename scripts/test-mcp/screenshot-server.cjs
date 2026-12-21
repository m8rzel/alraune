#!/usr/bin/env node
// Test MCP server (stdio, no network) with a "screenshot" tool that returns a PNG in MCP format:
// { type: 'image', data: <base64>, mimeType: 'image/png' }. For tests and test instances only.
const { makePng } = require('./png.cjs')

const send = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const TOOL = { name: 'screenshot', description: 'Returns a test image (PNG)', inputSchema: { type: 'object', properties: {} } }

function handle(msg) {
  if (msg.id === undefined) return // Benachrichtigung
  switch (msg.method) {
    case 'initialize':
      return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'test-screenshot', version: '1.0.0' } } })
    case 'tools/list':
      return send({ jsonrpc: '2.0', id: msg.id, result: { tools: [TOOL] } })
    case 'tools/call':
      if (msg.params?.name !== 'screenshot') return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Unbekanntes Werkzeug' } })
      return send({
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text: 'Bildschirmfoto (Testbild 320×200)' }, { type: 'image', data: makePng().toString('base64'), mimeType: 'image/png' }] }
      })
    case 'ping':
      return send({ jsonrpc: '2.0', id: msg.id, result: {} })
    default:
      return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Methode unbekannt' } })
  }
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    try {
      handle(JSON.parse(line))
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    }
  }
})
process.stdin.on('end', () => process.exit(0))
