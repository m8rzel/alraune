// Vorlagen für „Neu aus einer Vorlage“ (Seitenleiste › Deine Bibliothek). Landen als Doc im Projekt.
import { localeTag, t } from '@shared/i18n'

export interface DocTemplate {
  title: string
  description: string
  content: (projectName: string) => string
}

const today = () => new Date().toLocaleDateString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric' })

// Getters: the text is translated when it is read, never at import time.
export const DOC_TEMPLATES: DocTemplate[] = [
  {
    get title() {
      return t('Project plan')
    },
    get description() {
      return t('Goal, milestones, open questions')
    },
    content: (p) => t('# Project plan – {project}\n\nAs of: {date}\n\n## Goal\n\n## Milestones\n\n1. \n2. \n3. \n\n## Open questions\n\n- \n', { project: p, date: today() })
  },
  {
    get title() {
      return t('Decision record')
    },
    get description() {
      return t('Context, options, decision')
    },
    content: (p) => t('# Decision – {project}\n\nDate: {date}\n\n## Context\n\n## Options\n\n- A: \n- B: \n\n## Decision\n\n## Consequences\n', { project: p, date: today() })
  },
  {
    get title() {
      return t('Release notes')
    },
    get description() {
      return t('New, changed, fixed')
    },
    content: (p) => t('# Release notes – {project}\n\n{date}\n\n## New\n\n## Changed\n\n## Fixed\n', { project: p, date: today() })
  },
  {
    get title() {
      return t('Meeting notes')
    },
    get description() {
      return t('Attendees, topics, action items')
    },
    content: (p) => t('# Meeting – {project}\n\n{date}\n\n## Attendees\n\n## Topics\n\n## Action items\n\n- [ ] \n', { project: p, date: today() })
  }
]
