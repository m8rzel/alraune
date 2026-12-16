// Hintergrund für Kontingente: Parser-Seitenkanal anschließen, Limits früherer Läufe wiederherstellen, Ollama einmal prüfen.
import { ollamaStatus } from './ollama'
import { initQuota } from './service'
import { registerStarter } from '../services/startup'

registerStarter('quota', () => {
  initQuota()
  void ollamaStatus().catch(() => {})
})
