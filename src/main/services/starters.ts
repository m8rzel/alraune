// Liste der Dienste, die beim App-Start laufen. Jedes Modul fügt hier eine Import-Zeile hinzu,
// deren Datei registerStarter(...) aufruft.
import '../threads/startup'
import '../threads/notify'
export {}
import '../mcp/start'
import '../handoff/starter'
import '../hub/starter'
import '../quota/starter'
import '../sync/starter'
