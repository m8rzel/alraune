import { PRODUCT_NAME } from '@shared/brand'
import { MCP_SERVER_NAME, MCP_TOOL_NAMES as T } from '../mcp/endpoint'
import { simulatorToolsAvailable } from './service'

const TOOLS = [T.simDevices, T.simOpen, T.simRun, T.simSnapshot, T.simTap, T.simSwipe, T.simType, T.simButton, T.simScreenshot, T.simLogs, T.simOpenUrl, T.simClose].join(', ')

/** Rule for threads that may use the iPhone simulator (own-browser-rule.ts is the model); empty where the tools do not exist. */
export function simulatorRule(projectId: string): string {
  if (!simulatorToolsAvailable(projectId)) return ''
  return `- iPhone/iPad apps (run, look at, test): use the ${PRODUCT_NAME} simulator tools: ${TOOLS}
  (MCP server "${MCP_SERVER_NAME}"; if they are not directly visible, search for them, e.g. ToolSearch "${MCP_SERVER_NAME} simulator"). The user
  watches the device next to the chat. You build the app yourself in the shell for the simulator (e.g. xcodebuild -sdk iphonesimulator,
  Expo/React Native included) and pass the finished .app to sim_run. For a web page use the browser tools instead.
  Do not operate simulators another way (xcrun simctl boot/shutdown/erase/install, Simulator.app, Device Hub, idb, baguette, other
  MCP servers): other devices may belong to the user or to another thread, and only the tools ask for permission.
  After a tap, look at the result (sim_snapshot, or sim_screenshot for layout and colors) before you claim that something works.
`
}
