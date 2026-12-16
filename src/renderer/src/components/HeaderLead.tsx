import { PanelLeft } from 'lucide-react'
import { useStore } from '../lib/store'

/** Bei eingeklappter Seitenleiste: Platz für die Ampel und Knopf zum Ausklappen. */
export function HeaderLead() {
  const s = useStore()
  if (!s.sidebarCollapsed) return null
  return (
    <span className="-ml-4 flex flex-none items-center pl-[78px]">
      <button aria-label="Seitenleiste ausklappen" title="Seitenleiste ausklappen (⌘\)" className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-[#F0EEEA] hover:text-ink" onClick={s.toggleSidebar}>
        <PanelLeft size={16} strokeWidth={1.8} />
      </button>
    </span>
  )
}
