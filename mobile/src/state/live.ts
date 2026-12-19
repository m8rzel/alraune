// Nachrichten live halten: message.created hängt an, message.delta verlängert den Text (Zuwachs, evtl. mehrere Token).
import { useEffect, useRef, useState } from 'react'
import type { Message } from '@/api/contract'
import { useMacEvents } from './data'

export function useLiveMessages(macId: string | undefined, projectId: string | undefined, threadId: string | null, loaded: Message[] | undefined, reload: () => void) {
  const [messages, setMessages] = useState<Message[]>(loaded ?? [])
  const pending = useRef(false)
  const known = useRef(new Set<string>())
  useEffect(() => {
    known.current = new Set(messages.map((m) => m.id))
  }, [messages])
  const reloadRef = useRef(reload)
  useEffect(() => {
    reloadRef.current = reload
  }, [reload])

  // Frisch geladener Stand ersetzt den Live-Stand (Server ist die Wahrheit) – Anpassung während des Renderns
  const [lastLoaded, setLastLoaded] = useState(loaded)
  if (loaded !== lastLoaded) {
    setLastLoaded(loaded)
    if (loaded) setMessages(loaded)
  }

  useMacEvents(macId, (e) => {
    if (e.type === 'message.created') {
      if (e.projectId !== projectId || (e.threadId ?? null) !== threadId) return
      setMessages((prev) => (prev.some((m) => m.id === e.message.id) ? prev : [...prev, e.message]))
    } else if (e.type === 'message.delta') {
      if (e.projectId !== projectId || (e.threadId ?? null) !== threadId) return
      // Nachricht noch unbekannt (z. B. created verpasst): nachladen statt raten
      if (!known.current.has(e.messageId)) {
        if (!pending.current) {
          pending.current = true
          reloadRef.current()
          setTimeout(() => (pending.current = false), 1000)
        }
        return
      }
      setMessages((prev) => prev.map((m) => (m.id === e.messageId ? { ...m, content: m.content + e.text } : m)))
    }
  })

  return messages
}
