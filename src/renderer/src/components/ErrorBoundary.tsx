import { Component, type ReactNode } from 'react'

/** Fängt Render-Fehler ab, damit die Oberfläche nie weiß bleibt. */
export class ErrorBoundary extends Component<{ children: ReactNode; label?: string }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error) {
    console.error('Oberflächenfehler', error)
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="font-serif text-xl">Hier ist etwas schiefgelaufen</span>
        <span className="max-w-[420px] text-[13px] text-muted">{this.props.label ?? 'Dieser Bereich'} konnte nicht angezeigt werden: {this.state.error.message}</span>
        <button className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 text-[13px] font-medium hover:bg-[#F7F6F3]" onClick={() => this.setState({ error: null })}>
          Erneut versuchen
        </button>
      </div>
    )
  }
}
