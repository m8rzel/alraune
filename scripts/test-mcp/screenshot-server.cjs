#!/usr/bin/env node
// Test-MCP-Server (stdio, ohne Netz) mit einem Werkzeug „screenshot“, das ein PNG im MCP-Format liefert:
// { type: 'image', data: <base64>, mimeType: 'image/png' }. Nur für Tests und Test-Instanzen.
const { makePng } = require('./png.cjs')

const send = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const TOOL = { name: 'screenshot', description: 'Liefert ein Testbild (PNG)', inputSchema: { type: 'object', properties: {} } }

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
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse-Fehler' } })
    }
  }
})
process.stdin.on('end', () => process.exit(0))
