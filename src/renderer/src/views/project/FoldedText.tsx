// Long texts of a thread in the project chat: the short version is visible, the rest is one click away.
import { useState } from 'react'
import type { Message } from '@shared/types'
import { hideInternalIds } from '@shared/notice-text'
import { t } from '@shared/i18n'
import type { ThreadRef } from '@shared/thread-links'
import { detailsOf, foldText } from '@shared/thread-result'
import { Markdown } from '../../components/Markdown'
import { MoreToggle } from '../../components/MoreToggle'

/** Result: "More" shows the whole text instead of the short one. */
export function FoldedText({ text, details, threads }: { text: string; details: string | null; threads?: ThreadRef[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-1.5">
      <Markdown text={hideInternalIds(open && details ? details : text)} linkTitles threads={threads} />
      {details && <MoreToggle open={open} onToggle={() => setOpen(!open)} />}
    </div>
  )
}

/** Message of a thread to the coordinator. Older ones have no short version of their own. */
export function ThreadNote({ m }: { m: Message }) {
  const stored = detailsOf(m)
  const { brief, details } = stored ? { brief: m.content, details: stored } : foldText(m.content)
  return (
    <div className="flex flex-col gap-1.5">
      <Markdown text={hideInternalIds(brief)} linkTitles />
      {details && <TechnicalDetails texts={[details]} />}
    </div>
  )
}

/** One folded line, however many messages are behind it. */
export function TechnicalDetails({ texts }: { texts: string[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-1.5" data-testid="technical-details">
      <MoreToggle open={open} onToggle={() => setOpen(!open)} label={t('Technical details')} />
      {open && (
        <div className="flex flex-col gap-3 border-l border-line pl-3 text-muted">
          {texts.map((text, i) => (
            <Markdown key={i} text={hideInternalIds(text)} className="md-card" />
          ))}
        </div>
      )}
    </div>
  )
}
