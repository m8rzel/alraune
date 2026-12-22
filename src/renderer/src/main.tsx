import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { initTheme } from './lib/theme'
import { initLocale } from './lib/locale'
import { PRODUCT_NAME } from '@shared/brand'

// Window title from the one name (index.html only carries it up to here)
document.title = PRODUCT_NAME

initTheme()
// Language before the first render: every t() call reads it
initLocale()

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
)
