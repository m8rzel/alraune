// Seitenleiste als eigenes Overlay von links (wie in der Claude-iOS-App), zusätzlich zur Tab-Leiste unten.
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'

const Ctx = createContext<{ open: boolean; setOpen: (v: boolean) => void }>({ open: false, setOpen: () => {} })

export function DrawerProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const value = useMemo(() => ({ open, setOpen }), [open])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useDrawer = () => useContext(Ctx)
