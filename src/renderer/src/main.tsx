import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { initTheme } from './lib/theme'
import { initFontSizes } from './lib/fontSize'
import { initLocale } from './lib/locale'
import { PRODUCT_NAME } from '@shared/brand'

// Window title from the one name (index.html only carries it up to here)
document.title = PRODUCT_NAME

initTheme()
initFontSizes()
// Language before the first render: every t() call reads it
initLocale()

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
)
