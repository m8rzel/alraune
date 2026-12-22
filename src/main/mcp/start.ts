// Registers the MCP server as a background service at app start.
import { registerStarter } from '../services/startup'
import { startAppMcpServer } from './server'

registerStarter('mcp', async () => {
  await startAppMcpServer()
})
