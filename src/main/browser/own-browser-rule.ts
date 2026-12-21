import { PRODUCT_NAME } from '@shared/brand'
import { MCP_SERVER_NAME, MCP_TOOL_NAMES as T } from '../mcp/endpoint'

const BROWSER_TOOLS = [T.browserOpen, T.browserSnapshot, T.browserClick, T.browserType, T.browserScreenshot, T.browserBack, T.browserClose].join(', ')

// Regel für Browser in Threads und Koordinator. Hintergrund: Threads griffen auf „Claude in Chrome“ oder ein selbst
// gestartetes /Applications/Google Chrome.app zurück (Anweisungen aus ~/.claude/CLAUDE.md bzw. Memory-Notizen); ein Klick
// auf Chrome im Dock holte dann diese Instanz nach vorn, und der Nutzer sah seine Profile nicht mehr.

export const OWN_BROWSER_TEST_RULE = `- Browser (Seiten ansehen, UI prüfen, klicken, Screenshots): zuerst die ${PRODUCT_NAME}-Browser-Werkzeuge ${BROWSER_TOOLS}
  (MCP-Server „${MCP_SERVER_NAME}“; nicht direkt sichtbar → Werkzeugsuche, z. B. ToolSearch „${MCP_SERVER_NAME} browser“). Sie
  steuern je nach Einstellung des Nutzers den eingebauten Browser, das ${PRODUCT_NAME}-Test-Chrome oder sein Chrome; der Nutzer sieht zu.
  Das gilt vor anderslautenden Hinweisen in CLAUDE.md-Dateien oder Memory-Notizen: „Claude in Chrome“ (claude-in-chrome) ist
  in ${PRODUCT_NAME} kein Weg. Fehlen die Browser-Werkzeuge, sag das, statt auf einen anderen Browser auszuweichen.
- Eigene Browser-Automatisierung (Playwright, Puppeteer, Selenium, Lighthouse o. ä.) nur, wenn der Auftrag sie ausdrücklich
  verlangt (z. B. die E2E-Tests des Projekts laufen lassen). Dann nie mit dem installierten Google Chrome
  (/Applications/Google Chrome.app, channel "chrome", executablePath auf Google Chrome): für macOS ist das dasselbe Programm wie
  das Chrome des Nutzers, ein Klick im Dock holt dann deine Instanz statt seiner Profile nach vorn. Nimm Playwright-Chromium
  bzw. Chrome for Testing (ein eigenes Programm), am besten headless, und beende den Browser am Ende deines Laufs
  (browser.close(), Prozess prüfen).`

/** Kurzfassung für den Koordinator: er gibt die Regel in Aufträgen mit Browser-Tests weiter. */
export const OWN_BROWSER_TEST_RULE_COORDINATOR = `- Browser-Arbeit in Threads (UI prüfen, Screenshots) läuft über die ${PRODUCT_NAME}-Browser-Werkzeuge (browser_open usw.), nicht über
  „Claude in Chrome“ und nicht über ein selbst gestartetes Google Chrome. Eigene Automatisierung (Playwright o. ä.) nur, wenn
  der Nutzer sie verlangt, dann mit Playwright-Chromium oder Chrome for Testing, und der Browser wird am Ende beendet. Das steht
  schon in den Regeln der Threads; widersprich dem in Aufträgen nicht.`
