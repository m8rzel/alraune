// Seite „Mit mir geteilt“ (Seitenleiste unter Projekte): was andere mit dir teilen, was noch auf eine Freigabe wartet,
// und „Aus Link übernehmen“ (auch ohne Konto).
import { LinkImport } from '../components/share/LinkImport'
import { NeedsSetup } from '../components/share/parts'
import { SharedWithMeList } from '../components/share/SharedWithMe'
import { useSyncReady } from '../components/share/shareApi'
import { Spinner } from '../components/ui'

export function SharedView() {
  const sync = useSyncReady()
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-8 pt-2 pb-12">
          <div className="flex flex-col gap-1">
            <h1 className="title-28">Mit mir geteilt</h1>
            <span className="text-[13.5px] text-muted">Projekte, die andere Personen oder deine Organisation mit dir teilen – und Links, die du als eigene Kopie übernehmen kannst.</span>
          </div>
          {!sync.loaded ? <Spinner /> : !sync.ready ? <NeedsSetup /> : <SharedWithMeList />}
          {/* geht auch ohne Konto: legt nur lokal ein Projekt an */}
          <LinkImport />
        </div>
      </div>
    </main>
  )
}
