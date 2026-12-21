import { PRODUCT_NAME } from '@shared/brand'
import { MCP_SERVER_NAME, MCP_TOOL_NAMES as T } from '../mcp/endpoint'

const BROWSER_TOOLS = [T.browserOpen, T.browserSnapshot, T.browserClick, T.browserType, T.browserScreenshot, T.browserBack, T.browserClose].join(', ')

// Regel für Browser in Threads und Koordinator. Hintergrund: Threads griffen auf „Claude in Chrome“ oder ein selbst
// gestartetes /Applications/Google Chrome.app zurück (Anweisungen aus ~/.claude/CLAUDE.md bzw. Memory-Notizen); ein Klick
// auf Chrome im Dock holte dann diese Instanz nach vorn, und der Nutzer sah seine Profile nicht mehr.

export const OWN_BROWSER_TEST_RULE = `- Browser (viewing pages, checking UI, clicking, screenshots): use the ${PRODUCT_NAME} browser tools first: ${BROWSER_TOOLS}
  (MCP server "${MCP_SERVER_NAME}"; if they are not directly visible, search for them, e.g. ToolSearch "${MCP_SERVER_NAME} browser"). Depending on
  the user's setting they drive the built-in browser, the ${PRODUCT_NAME} test Chrome or the user's Chrome; the user watches.
  This takes precedence over conflicting notes in CLAUDE.md files or memory notes: "Claude in Chrome" (claude-in-chrome) is
  not an option in ${PRODUCT_NAME}. If the browser tools are missing, say so instead of falling back to another browser.
- Your own browser automation (Playwright, Puppeteer, Selenium, Lighthouse or similar) only when the task explicitly asks
  for it (e.g. running the project's E2E tests). Then never with the installed Google Chrome
  (/Applications/Google Chrome.app, channel "chrome", executablePath pointing to Google Chrome): on macOS that is the same app as
  the user's Chrome, and a click in the Dock then brings your instance to the front instead of their profiles. Use Playwright Chromium
  or Chrome for Testing (a separate app), preferably headless, and quit the browser at the end of your run
  (browser.close(), check the process).`

/** Kurzfassung für den Koordinator: er gibt die Regel in Aufträgen mit Browser-Tests weiter. */
export const OWN_BROWSER_TEST_RULE_COORDINATOR = `- Browser work in threads (checking UI, screenshots) goes through the ${PRODUCT_NAME} browser tools (browser_open etc.), not through
  "Claude in Chrome" and not through a self-started Google Chrome. Own automation (Playwright or similar) only when
  the user asks for it, then with Playwright Chromium or Chrome for Testing, and the browser is quit at the end. This is
  already in the threads' rules; do not contradict it in tasks.`
