// Registriert den MCP-Server als Hintergrunddienst beim App-Start.
import { registerStarter } from '../services/startup'
import { startAppMcpServer } from './server'

registerStarter('mcp', async () => {
  await startAppMcpServer()
})
