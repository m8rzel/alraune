// Koordinator-Wahl (Harness, Modell, Aufwand) – je Projekt oder als globaler Standard.
import type { HarnessId } from '../types'

export interface CoordinatorChoice {
  harness: HarnessId
  model: string | null
  effort: string | null
}
