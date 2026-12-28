import { PRODUCT_NAME } from '@shared/brand'
import { MCP_SERVER_NAME, MCP_TOOL_NAMES as T } from '../mcp/endpoint'

const BROWSER_TOOLS = [T.browserOpen, T.browserSnapshot, T.browserClick, T.browserType, T.browserScreenshot, T.browserBack, T.browserClose].join(', ')

// Rule for browsers in threads and the coordinator. Background: threads fell back to "Claude in Chrome" or a self-
// started /Applications/Google Chrome.app (instructions from ~/.claude/CLAUDE.md or memory notes); a click
// on Chrome in the Dock then brought this instance to the front, and the user no longer saw their profiles.

export const OWN_BROWSER_TEST_RULE = `- Browser (viewing pages, checking UI, clicking, screenshots): use the ${PRODUCT_NAME} browser tools first: ${BROWSER_TOOLS}
  (MCP server "${MCP_SERVER_NAME}"; if they are not directly visible, search for them, e.g. ToolSearch "${MCP_SERVER_NAME} browser"). Depending on
  the user's setting they drive the built-in browser, the ${PRODUCT_NAME} test Chrome or the user's Chrome; the user watches.
  This takes precedence over conflicting notes in CLAUDE.md files or memory notes: "Claude in Chrome" (claude-in-chrome) is
  not an option in ${PRODUCT_NAME}. If the browser tools are missing, say so instead of falling back to another browser.
  When you no longer need the page, close it with ${T.browserClose} (not if the user should look at it or sign in there).
- Your own browser automation (Playwright, Puppeteer, Selenium, Lighthouse or similar) only when the task explicitly asks
  for it (e.g. running the project's E2E tests). Then never with the installed Google Chrome
  (/Applications/Google Chrome.app, channel "chrome", executablePath pointing to Google Chrome): on macOS that is the same app as
  the user's Chrome, and a click in the Dock then brings your instance to the front instead of their profiles. Use Playwright Chromium
  or Chrome for Testing (a separate app), preferably headless, and quit the browser at the end of your run
  (browser.close(), check the process).`

/** Short version for the coordinator: it passes the rule on in tasks with browser tests. */
export const OWN_BROWSER_TEST_RULE_COORDINATOR = `- Browser work in threads (checking UI, screenshots) goes through the ${PRODUCT_NAME} browser tools (browser_open etc.), not through
  "Claude in Chrome" and not through a self-started Google Chrome. Own automation (Playwright or similar) only when
  the user asks for it, then with Playwright Chromium or Chrome for Testing, and the browser is quit at the end. This is
  already in the threads' rules; do not contradict it in tasks.`
