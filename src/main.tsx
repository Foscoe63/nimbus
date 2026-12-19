import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/globals.css'
import './styles/rtl.css'

const reportWindowError = (level: string, msg: string): void => {
  try { (window as any).nimbus?.logRenderer?.(level, msg) } catch { /* ignore */ }
}
window.addEventListener('error', (e) => reportWindowError('error', (e.message || 'Unknown error') + ' @ ' + (e.filename || '') + ':' + (e.lineno || '')))
window.addEventListener('unhandledrejection', (e) => reportWindowError('error', 'Unhandled rejection: ' + String((e.reason as any)?.message || e.reason)))

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
