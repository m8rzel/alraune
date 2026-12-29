// Fallback via the sync server – not built yet.
// This is where the path goes later when the tailnet is not reachable (iPhone without Tailscale, Mac in a foreign
// network): calls and events then run end-to-end encrypted via Alraune's sync server.
// Until then every call throws; the selection logic (select.ts) then shows the message of the tailnet path.
import type { EventsResponse, Hello, RemoteChannel } from './contract'
import { UnreachableError, type Args, type Result, type Transport } from './transport'
import { t } from '@/i18n'

const notYet = () => t('Sync route not available yet')

export class SyncTransport implements Transport {
  readonly kind = 'sync' as const

  async call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
    void channel
    void args
    throw new UnreachableError(notYet())
  }

  async poll(): Promise<EventsResponse> {
    throw new UnreachableError(notYet())
  }

  async hello(): Promise<Hello> {
    throw new UnreachableError(notYet())
  }

  async artifactPreview(): Promise<null> {
    throw new UnreachableError(notYet())
  }

  async artifactCall(): Promise<unknown> {
    throw new UnreachableError(notYet())
  }

  async mediaUrl(): Promise<string> {
    throw new UnreachableError(notYet())
  }

  async artifactFile(): Promise<never> {
    throw new UnreachableError(notYet())
  }

  async simPicture(): Promise<string> {
    throw new UnreachableError(notYet())
  }
}
