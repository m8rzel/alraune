// Teilen-Dialog, Lese-Links: was der neue Link zeigt – ganzes Projekt, ein Thread, ein Doc oder ein Design.
import { useApi } from '../../lib/api'
import { Select } from '../controls'
import { linkTargetSelectOptions, type LinkTargetValue } from './shareModel'

export function LinkTargetPicker({ projectId, value, onChange }: { projectId: string; value: LinkTargetValue; onChange: (v: LinkTargetValue) => void }) {
  const targets = useApi('share.linkTargets', [projectId], (e) => e.type === 'project.updated' || e.type === 'share.updated')
  const options = linkTargetSelectOptions(targets.data ?? [])
  return (
    <Select
      label="Inhalt des Links"
      value={options.some((o) => o.value === value) ? value : 'project'}
      onChange={onChange}
      options={options}
      searchable={options.length > 8}
      testId="link-target"
      className="@[480px]:max-w-[320px]"
    />
  )
}
