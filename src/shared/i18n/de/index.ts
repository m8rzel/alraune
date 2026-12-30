// German catalog: English source text → German. One file per area so translations stay close to their code.
// Keys with a context are written as ctxKey('context', 'Source') → 'context\u0004Source'.
import common from './common'
import appMenu from './app-menu'
import rendererViews from './renderer-views'
import rendererHub from './renderer-hub'
import rendererComponents from './renderer-components'
import rendererPanels from './renderer-panels'
import mainAgents from './main-agents'
import mainHub from './main-hub'
import mainSync from './main-sync'
import mainRuntime from './main-runtime'
import mainMisc from './main-misc'
import shared from './shared'
import server from './server'
import simulator from './simulator'
import accounts from './accounts'
import runa from './runa'
import buddy from './buddy'

const parts: Record<string, string>[] = [buddy, runa, simulator, accounts, common, appMenu, rendererViews, rendererHub, rendererComponents, rendererPanels, mainAgents, mainHub, mainSync, mainRuntime, mainMisc, shared, server]

const de: Record<string, string> = Object.assign({}, ...parts)
export default de
