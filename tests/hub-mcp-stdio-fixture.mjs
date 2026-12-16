// Mini-MCP-Server über stdio für tests/hub-connectors.test.ts. Verlangt HUB_TEST_TOKEN=geheim-123 in der Umgebung.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

if (process.env.HUB_TEST_TOKEN !== 'geheim-123') {
  process.stderr.write(`falsches Token: ${process.env.HUB_TEST_TOKEN ?? 'keins'}\n`)
  process.exit(3)
}
const server = new McpServer({ name: 'hub-test', version: '1.0.0' })
server.registerTool('ping', { description: 'Antwortet mit pong' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }))
server.registerTool('echo', { description: 'Gibt nichts zurück' }, async () => ({ content: [{ type: 'text', text: '' }] }))
await server.connect(new StdioServerTransport())
