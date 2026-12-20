// Rückfall über den Sync-Server – noch nicht gebaut.
// Hierher kommt später der Weg, wenn das Tailnet nicht erreichbar ist (iPhone ohne Tailscale, Mac in fremdem
// Netz): Aufrufe und Events laufen dann Ende-zu-Ende verschlüsselt über den Sync-Server von Alraune.
// Bis dahin wirft jeder Aufruf; die Auswahl-Logik (select.ts) zeigt dann die Meldung des Tailnet-Wegs.
import type { EventsResponse, Hello, RemoteChannel } from './contract'
import { UnreachableError, type Args, type Result, type Transport } from './transport'

const NOT_YET = 'Sync-Weg noch nicht verfügbar'

export class SyncTransport implements Transport {
  readonly kind = 'sync' as const

  async call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
    void channel
    void args
    throw new UnreachableError(NOT_YET)
  }

  async poll(): Promise<EventsResponse> {
    throw new UnreachableError(NOT_YET)
  }

  async hello(): Promise<Hello> {
    throw new UnreachableError(NOT_YET)
  }

  async artifactPreview(): Promise<null> {
    throw new UnreachableError(NOT_YET)
  }

  async artifactCall(): Promise<unknown> {
    throw new UnreachableError(NOT_YET)
  }
}
