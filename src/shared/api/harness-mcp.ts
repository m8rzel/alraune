// IPC channels and types: own MCP servers that a harness brings along from the user's configuration.
// Only name, kind and location – no commands, URLs, headers, environment variables or tokens.
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { HarnessId } from '../types'

export interface HarnessUserMcpServer {
  name: string
  transport: 'http' | 'stdio' | 'sse' | 'unknown'
  /** Location, e.g. "~/.gemini/settings.json" (home as ~). */
  origin: string
  /** Turned off in the source (enabled = false / disabled = true). */
  disabled: boolean
}

export interface HarnessUserMcp {
  harness: HarnessId
  servers: HarnessUserMcpServer[]
  /** Unreadable/broken files: only path, line, column – never content. */
  errors: string[]
}

export interface HarnessMcpApi {
  /** Own MCP servers per harness (read-only, from the CLIs' configuration files). */
  'harness.userMcp': () => HarnessUserMcp[]
}
