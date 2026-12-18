import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { initTheme } from './lib/theme'
import { PRODUCT_NAME } from '@shared/brand'

// Fenstertitel aus dem einen Namen (index.html trägt ihn nur bis hierher)
document.title = PRODUCT_NAME

initTheme()

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
)
