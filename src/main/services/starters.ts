// List of services that run at app start. Each module adds an import line here,
// whose file calls registerStarter(...).
import '../threads/startup'
import '../threads/notify'
export {}
import '../mcp/start'
import '../handoff/starter'
import '../hub/starter'
import '../quota/starter'
import '../sync/starter'
import '../runa/starter'
import '../buddy/ipc'
