// Coordinator choice (harness, model, effort) – per project or as the global default.
import type { HarnessId } from '../types'

export interface CoordinatorChoice {
  harness: HarnessId
  model: string | null
  effort: string | null
}
