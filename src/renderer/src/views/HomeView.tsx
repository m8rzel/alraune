import { harnessesFor, quotasFor } from '@shared/harness-pick'
import { useEffect, useRef, useState } from 'react'
import { Ghost, MessageSquare, SquarePen } from 'lucide-react'
import { Composer, type ComposerHandle } from '../components/Composer'
import { HomeTargetPicker, harnessBlocked, homeTargetLabel, type HomeTarget } from '../components/composer/HomeTargetPicker'
import { UsageRing } from '../components/composer/UsageRing'
import { ArtifactPreview } from '../components/ArtifactPreview'
import { KIND_TINT } from '../lib/artifacts'
import { act, friendlyError, invoke, onUiEvent, useApi } from '../lib/api'
import { getPref, PREF, setPref, usePref } from '../lib/prefs'
import type { MessageTag } from '@shared/tags'
import { toast } from '../lib/toast'
import { useAllArtifacts, type ArtifactRow } from '../lib/artifacts'
import { HOME_AGAIN_EVENT, useStore } from '../lib/store'
import { agoShort, cx } from '../lib/format'
import { IconButton, ProjectIcon } from '../components/ui'
import { Select } from '../components/controls'
import type { ConnectorPick } from '@shared/api/hub'
import { INBOX_PROJECT_ID } from '@shared/types'
import { INCOGNITO_HARNESSES, type IncognitoChat } from '@shared/api/incognito'
import { IncognitoMessages, IncognitoNote } from '../components/IncognitoChat'
import { BrandMark } from '../components/BrandMark'
import { createTag, TAG_TILES } from '../components/composer/Tags'
import { ArtifactThumbnail } from '../components/hub/ArtifactThumbnail'
import { t } from '@shared/i18n'

function greeting(name: string): string {
  const h = new Date().getHours()
  if (h < 5) return name ? t('Good night, {name}', { name }) : t('Good night')
  if (h < 11) return name ? t('Good morning, {name}', { name }) : t('Good morning')
  if (h < 18) return name ? t('Good afternoon, {name}', { name }) : t('Good afternoon')
  return name ? t('Good evening, {name}', { name }) : t('Good evening')
}

export function HomeView() {
  const s = useStore()
  const active = s.projects.filter((p) => !p.archived)
  // '' = without a project (chat). Preset to the last opened project, otherwise without a project.
  const [pid, setPid] = useState<string>(() => (s.projectId && active.some((p) => p.id === s.projectId) ? s.projectId : ''))
  // Incognito chat (ghost top right): without a project, without saving; the history lives only in the main process
  const [incognito, setIncognito] = useState(false)
  const composerHandle = useRef<ComposerHandle>(null)
  const [chat, setChat] = useState<IncognitoChat | null>(null)
  const chatRef = useRef<string | null>(null)
  const project = incognito ? undefined : active.find((p) => p.id === pid)
  // Nothing chosen yet (null): with a project the coordinator, without a project automatic
  const [savedTarget, setSavedTarget] = usePref<HomeTarget | null>('homeTarget', null)
  const [model, setModel] = useState<string | null>(null)
  // One-time draft (e.g. the library's "Create something new" tile): take it over and discard it immediately
  const [draft] = useState(() => getPref<string | null>(PREF.homeDraft, null))
  // Kind as a pill (tile or "Create something new" menu): also when the home page is already open
  const [draftTagId] = usePref<string | null>(PREF.homeDraftTag, null)
  const [draftTags, setDraftTags] = useState<MessageTag[] | undefined>(undefined)
  useEffect(() => {
    if (!draftTagId) return
    // "Create your own" (no instruction): empty pill list – still puts the cursor in the field
    const tile = TAG_TILES.find((t) => t.id === draftTagId)
    setDraftTags(tile ? [createTag(tile)] : [])
    setPref(PREF.homeDraftTag, null)
  }, [draftTagId])
  useEffect(() => {
    if (draft !== null) setPref(PREF.homeDraft, null)
  }, [draft])
  // Without a project there is no coordinator → automatic; incognito only harnesses whose history can be safely deleted
  const plainTarget: HomeTarget = !savedTarget ? (project ? 'coordinator' : 'auto') : !project && savedTarget === 'coordinator' ? 'auto' : savedTarget
  const target: HomeTarget = incognito && plainTarget !== 'auto' && (plainTarget === 'coordinator' || !INCOGNITO_HARNESSES.includes(plainTarget)) ? 'auto' : plainTarget
  const harnessApi = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  // Several accounts: state and levels of the account this project uses
  const pins = useApi('accounts.project', project ? [project.id] : null, (e) => e.type === 'project.updated' || e.type === 'harness.updated')
  const harness = { ...harnessApi, data: harnessesFor(harnessApi.data, project ? pins.data : undefined) }
  // Plus menu "Connectors": the project's coordinator or the new chat's draft (applies from the first message)
  // Without a project: inbox (same fixed ID as ensureInbox; the selection applies even before it exists)
  const draftProjectId: string = project?.id ?? INBOX_PROJECT_ID
  const connectorPick: ConnectorPick =
    project && target === 'coordinator'
      ? { kind: 'coordinator', projectId: project.id }
      : { kind: 'draft', projectId: draftProjectId, harness: target === 'auto' || target === 'coordinator' ? null : target }
  const quotaApi = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  const quotas = { ...quotaApi, data: quotasFor(quotaApi.data, project ? pins.data : undefined) }
  const coordinator = useApi('coordinator.effective', project ? [project.id] : null, (e) => e.type === 'projects.changed' || e.type === 'project.updated')

  const { rows } = useAllArtifacts(active)
  const [preview, setPreview] = useState<ArtifactRow | null>(null)
  // As in the draft: "Good afternoon, Marcel" – first name from the macOS account
  const account = useApi('ui.account', [])
  const firstName = (account.data?.fullName ?? '').trim().split(/\s+/)[0] ?? ''

  // Incognito chat: state only via incognito.updated (never goes through sync or remote control)
  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type === 'incognito.updated' && e.chat.id === chatRef.current) setChat(e.chat)
      }),
    []
  )
  // Leaving (home page closed, window reloaded): delete the harness's session files and working folder
  const endChat = () => {
    const id = chatRef.current
    chatRef.current = null
    setChat(null)
    if (id) void invoke('incognito.end', id).catch(() => undefined)
  }
  useEffect(() => {
    // "New" in the sidebar: new chat, incognito ends (as on claude.ai)
    const again = () => {
      endChat()
      setIncognito(false)
    }
    window.addEventListener('beforeunload', endChat)
    window.addEventListener(HOME_AGAIN_EVENT, again)
    return () => {
      window.removeEventListener('beforeunload', endChat)
      window.removeEventListener(HOME_AGAIN_EVENT, again)
      endChat()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const toggleIncognito = () => {
    if (incognito) endChat()
    setIncognito(!incognito)
  }
  const sendIncognito = async (text: string) => {
    const fixed = target === 'auto' || target === 'coordinator' ? null : target
    try {
      if (chatRef.current) {
        await invoke('incognito.send', chatRef.current, text)
        return
      }
      const c = await invoke('incognito.start', { prompt: text, harness: fixed, model: fixed ? model : null })
      chatRef.current = c.id
      setChat(c)
    } catch (err) {
      toast.error(friendlyError(err))
      return false
    }
  }

  const send = async (text: string) => {
    if (incognito) return sendIncognito(text)
    if (project && target === 'coordinator') {
      s.openProject(project.id)
      await act('chat.send', project.id, text)
      return
    }
    const fixed = target === 'auto' || target === 'coordinator' ? undefined : target
    if (fixed) {
      if (!harness.data) {
        toast.info(t('Harnesses are still being checked – send again in a moment'))
        return false
      }
      const why = harnessBlocked(harness.data?.find((h) => h.id === fixed), quotas.data?.find((q) => q.harness === fixed))
      if (why) {
        toast.error(`${homeTargetLabel(fixed)}: ${why}`)
        return false
      }
    }
    // Without a project: built-in "Ohne Projekt", each chat in its own folder
    const projectId = project?.id ?? (await invoke('inbox.ensure').catch(() => null))?.id
    if (!projectId) {
      toast.error(t('Couldn’t create the chat'))
      return false
    }
    const th = await act('threads.start', { projectId, title: '', prompt: text, harness: fixed, model: fixed ? (model ?? undefined) : undefined, fromDraft: true })
    if (!th) return false
    s.openThread(projectId, th.id, th.title)
  }
  // New chat with a fixed harness (without a project or in the selected project): start the CLI already while typing
  // (the main process checks whether it fits; in a project only locally, with its own worktree)
  const warmTarget = target !== 'auto' && target !== 'coordinator' ? target : null
  const warmProject = project?.id ?? null
  const prewarm = () => {
    if (!warmTarget || incognito) return
    void (warmProject ? Promise.resolve({ id: warmProject }) : invoke('inbox.ensure'))
      .then((p) => p && invoke('threads.prewarmNew', { projectId: p.id, harness: warmTarget, model }))
      .catch(() => null)
  }
  useEffect(() => {
    if (!warmTarget || incognito) return
    const timer = setTimeout(prewarm, 1500)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warmTarget, model, warmProject, incognito])
  const ringHarness = target === 'coordinator' ? (coordinator.data?.harness ?? null) : target === 'auto' ? null : target
  const placeholder = incognito
    ? target === 'auto'
      ? t('Incognito chat – harness picked automatically')
      : t('Incognito chat – with {harness}', { harness: homeTargetLabel(target) })
    : project && target === 'coordinator'
      ? t('What’s next in {project}?', { project: project.name })
      : project
        ? target === 'auto'
          ? t('New thread in {project} – routing picks the harness', { project: project.name })
          : t('New thread in {project} – with {harness}', { project: project.name, harness: homeTargetLabel(target) })
        : target === 'auto'
          ? t('New chat – routing picks the harness')
          : t('New chat – with {harness}', { harness: homeTargetLabel(target) })

  const composer = (
    <Composer
      handle={composerHandle}
      size="lg"
      autoFocus
      key={chat?.id ?? 'home'}
      initial={chat ? undefined : (draft ?? undefined)}
      initialTags={chat ? undefined : draftTags}
      addInitialTags
      placeholder={placeholder}
      onSend={send}
      onFocus={prewarm}
      busy={incognito && chat?.status === 'running'}
      onStop={chat ? () => void invoke('incognito.stop', chat.id).catch(() => undefined) : undefined}
      noFiles={incognito}
      projectId={project?.id}
      connectorPick={incognito ? null : connectorPick}
      footer={
        <>
          <HomeTargetPicker
            target={target}
            model={model}
            withCoordinator={!!project && !incognito}
            coordinatorHarness={coordinator.data?.harness ?? null}
            list={incognito ? harness.data?.filter((h) => INCOGNITO_HARNESSES.includes(h.id)) : harness.data}
            quotas={quotas.data}
            onTarget={(t) => {
              setSavedTarget(t)
              setModel(null)
            }}
            onModel={setModel}
          />
          {ringHarness && (
            <UsageRing harness={ringHarness} quota={quotas.data?.find((q) => q.harness === ringHarness)} plan={harness.data?.find((h) => h.id === ringHarness)?.plan} />
          )}
        </>
      }
    />
  )
  const ghost = (
    <IconButton
      label={incognito ? t('End incognito chat') : t('Incognito chat')}
      aria-pressed={incognito}
      onClick={toggleIncognito}
      className={cx(incognito && 'bg-hover text-ink')}
    >
      <Ghost size={17} strokeWidth={1.8} />
    </IconButton>
  )

  // Running incognito chat: history on top, input at the bottom, ghost in the header
  if (incognito && chat)
    return (
      <main className="flex h-full min-w-0 flex-1 flex-col">
        <div className="drag flex h-[48px] flex-none items-center gap-2 border-b border-dashed border-line2 px-4">
          <span className="flex min-w-0 items-center gap-2 text-[14px] text-ink">
            <Ghost size={16} strokeWidth={1.8} aria-hidden />
            <span className="truncate font-medium">{t('Incognito chat')}</span>
            <span className="label-mono truncate text-xs text-faint">{homeTargetLabel(chat.harness)}</span>
          </span>
          <div className="ml-auto flex items-center gap-1">
            <IconButton label={t('New incognito chat')} onClick={endChat}>
              <SquarePen size={16} strokeWidth={1.8} />
            </IconButton>
            {ghost}
          </div>
        </div>
        <IncognitoMessages chat={chat} composer={composerHandle} onSend={sendIncognito} />
        <div className="mx-auto flex w-full max-w-[min(65rem,calc(50%+384px))] flex-none flex-col gap-2 px-6 pb-5">
          {composer}
          <IncognitoNote />
        </div>
      </main>
    )

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="drag flex h-[48px] flex-none items-center justify-end px-4">{ghost}</div>
      <div className="flex flex-1 flex-col items-center justify-center gap-[22px] px-6 pt-4 pb-16">
        {incognito ? (
          <h1 className="title-40 flex items-center gap-3.5">
            <Ghost size={36} strokeWidth={1.6} className="text-ink" aria-hidden />
            {t('Incognito chat')}
          </h1>
        ) : (
          <h1 className="title-40 flex items-center gap-3.5">
            <BrandMark size={38} className="text-ink" />
            {greeting(firstName)}
          </h1>
        )}
        <div className="flex w-full max-w-[640px] flex-col gap-2">
          {composer}
          {incognito ? (
            <IncognitoNote />
          ) : (
            <div className="flex items-center gap-3.5 px-3 text-[13px] text-ink2">
              <Select
                label={t('Choose project')}
                variant="ghost"
                value={pid}
                onChange={setPid}
                width={220}
                options={[
                  { value: '', label: t('No project'), icon: <MessageSquare size={15} className="text-muted" /> },
                  ...active.map((p) => ({ value: p.id, label: p.name, icon: <ProjectIcon id={p.id} name={p.name} color={p.color} size={16} /> }))
                ]}
              />
              <button className="whitespace-nowrap text-muted hover:text-ink" onClick={() => s.setDialog({ kind: 'newProject' })}>
                {t('+ New project')}
              </button>
              {!project && (
                <span className="ml-auto truncate text-muted" title={t('Chats appear on the left under “Chats” and can be moved into a project later')}>
                  {t('Ends up on the left under “Chats”')}
                </span>
              )}
            </div>
          )}
        </div>

        {!incognito && rows.length > 0 && (
          <div className="mt-[26px] flex w-full max-w-[640px] flex-col gap-2.5">
            <div className="flex px-1.5 text-[13px] text-muted">
              {t('Latest artifacts')}
              <button className="ml-auto hover:text-ink" onClick={() => s.go('library')}>
                {t('Show all')}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              {rows.slice(0, 3).map((a) => (
                <button key={a.id} onClick={() => setPreview(a)} title={a.title} className="flex flex-col overflow-hidden rounded-xl border border-line bg-raised text-left transition-shadow hover:shadow-[0_4px_14px_rgba(0,0,0,0.06)]">
                  <ArtifactThumbnail id={a.id} version={a.version} kind={a.kind} label={KIND_TINT[a.kind].label} className="aspect-[16/10] w-full border-b border-line" />
                  <span className="flex items-center gap-1.5 px-2.5 py-[9px] text-[13px]">
                    <span className="min-w-0 flex-1 truncate">{a.title}</span>
                    <span className="label-mono text-xs text-faint">{agoShort(a.createdAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {preview && <ArtifactPreview artifact={preview} onClose={() => setPreview(null)} />}
    </main>
  )
}
