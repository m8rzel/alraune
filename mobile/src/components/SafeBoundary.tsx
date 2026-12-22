// Catches render errors so that one broken part does not end the whole app: the error is remembered
// (crashLog) and a short notice with "Try again" takes its place. RootError is the last net for the whole app
// (expo-router ErrorBoundary of the root layout) and must not depend on the app's providers.
import { Component, useEffect, type ReactNode } from 'react'
import { Pressable, Text, useColorScheme, View } from 'react-native'
import { recordError } from '@/lib/crashLog'
import { t } from '@/i18n'

export class SafeBoundary extends Component<{ children: ReactNode; where: string; fallback?: (retry: () => void) => ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: unknown) {
    recordError(error, this.props.where)
  }
  retry = () => this.setState({ failed: false })
  render() {
    if (!this.state.failed) return this.props.children
    return this.props.fallback ? this.props.fallback(this.retry) : <ErrorNotice onRetry={this.retry} />
  }
}

function ErrorNotice({ onRetry, message }: { onRetry: () => void; message?: string }) {
  const dark = useColorScheme() === 'dark'
  const ink = dark ? '#f2f2f3' : '#111113'
  const muted = dark ? '#9a9aa2' : '#5f5f67'
  return (
    <View style={{ gap: 10, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: dark ? '#2c2c31' : '#e4e4e7' }}>
      <Text style={{ fontSize: 15, fontWeight: '600', color: ink }}>{t('Something went wrong here.')}</Text>
      <Text style={{ fontSize: 13.5, color: muted }}>{message ?? t('The rest of the app keeps working. What you typed is kept.')}</Text>
      <Pressable onPress={onRetry} accessibilityRole="button" style={{ alignSelf: 'flex-start', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 18, backgroundColor: dark ? '#26262b' : '#ececef' }}>
        <Text style={{ fontSize: 14, color: ink }}>{t('Try again')}</Text>
      </Pressable>
    </View>
  )
}

/** Fallback for the whole app (export ErrorBoundary in app/_layout.tsx). */
export function RootError({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  const dark = useColorScheme() === 'dark'
  useEffect(() => recordError(error, 'root'), [error])
  return (
    <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: dark ? '#0f0f11' : '#ffffff' }}>
      <ErrorNotice onRetry={() => void retry()} message={t('Alraune hit an error and restarted this view. What you typed is kept.')} />
    </View>
  )
}
