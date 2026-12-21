import { Component, type ReactNode } from 'react'
import { t } from '@shared/i18n'

/** Fängt Render-Fehler ab, damit die Oberfläche nie weiß bleibt. */
export class ErrorBoundary extends Component<{ children: ReactNode; label?: string }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error) {
    console.error('UI error', error)
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="title-20">{t('Something went wrong here')}</span>
        <span className="max-w-[420px] text-[13px] text-muted">{t('{area} could not be displayed: {message}', { area: this.props.label ?? t('This area'), message: this.state.error.message })}</span>
        <button className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 text-[13px] font-medium hover:bg-hover" onClick={() => this.setState({ error: null })}>
          {t('Try again')}
        </button>
      </div>
    )
  }
}
