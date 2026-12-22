// "Shared with me" page (sidebar below Projects): what others share with you, what is still waiting for approval,
// and "Import from link" (also without an account).
import { LinkImport } from '../components/share/LinkImport'
import { NeedsSetup } from '../components/share/parts'
import { SharedWithMeList } from '../components/share/SharedWithMe'
import { useSyncReady } from '../components/share/shareApi'
import { Spinner } from '../components/ui'
import { t } from '@shared/i18n'

export function SharedView() {
  const sync = useSyncReady()
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-8 pt-2 pb-12">
          <div className="flex flex-col gap-1">
            <h1 className="title-28">{t('Shared with me')}</h1>
            <span className="text-[13.5px] text-muted">{t('Projects that other people or your organization share with you – and links you can take over as your own copy.')}</span>
          </div>
          {!sync.loaded ? <Spinner /> : !sync.ready ? <NeedsSetup /> : <SharedWithMeList />}
          {/* works without an account too: only creates a project locally */}
          <LinkImport />
        </div>
      </div>
    </main>
  )
}
