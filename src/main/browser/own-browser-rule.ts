// Regel für eigene Browser-Tests der Agenten (Playwright, Puppeteer, Selenium …), in den Anweisungen für Threads und
// Koordinator. Hintergrund: Ein Thread hatte /Applications/Google Chrome.app mit Wegwerf-Profil gestartet und offen
// gelassen; ein Klick auf Chrome im Dock holte diese Instanz nach vorn, und der Nutzer sah seine Profile nicht mehr.

export const OWN_BROWSER_TEST_RULE = `- Eigene Browser-Tests (Playwright, Puppeteer, Selenium, Lighthouse o. ä.) startest du nie mit dem installierten Google Chrome
  (/Applications/Google Chrome.app, channel "chrome", executablePath auf Google Chrome): für macOS ist das dasselbe Programm wie
  das Chrome des Nutzers, ein Klick im Dock holt dann deine Instanz statt seiner Profile nach vorn. Nimm Playwright-Chromium
  bzw. Chrome for Testing (ein eigenes Programm) und beende den Browser am Ende deines Laufs (browser.close(), Prozess prüfen).`

/** Kurzfassung für den Koordinator: er gibt die Regel in Aufträgen mit Browser-Tests weiter. */
export const OWN_BROWSER_TEST_RULE_COORDINATOR = `- Aufträge mit eigenen Browser-Tests (Playwright o. ä.): Threads nutzen dafür nie das installierte Google Chrome, sondern
  Playwright-Chromium oder Chrome for Testing, und beenden den Browser am Ende des Laufs. Das steht schon in ihren Regeln; widersprich dem in Aufträgen nicht.`
