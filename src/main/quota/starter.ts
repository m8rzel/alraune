// Background for quotas: attach the parser side channel, restore limits from earlier runs, check Ollama once.
import { ollamaStatus } from './ollama'
import { initQuota } from './service'
import { registerStarter } from '../services/startup'

registerStarter('quota', () => {
  initQuota()
  void ollamaStatus().catch(() => {})
})
