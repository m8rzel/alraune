// Mini MCP server over stdio for tests/hub-connectors.test.ts. Requires HUB_TEST_TOKEN=geheim-123 in the environment.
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
