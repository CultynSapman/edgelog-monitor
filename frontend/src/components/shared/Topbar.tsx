import { useAppStore } from '../../store/appStore'
import styles from './Topbar.module.css'

const NAV = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'alerts',    label: 'Alerts' },
  { id: 'research',  label: 'Research' },
  { id: 'themes',    label: 'Themes' },
  { id: 'journal',   label: 'Journal' },
  { id: 'studies',   label: 'Chart Studies' },
  { id: 'glossary',  label: 'Glossary' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'trade-studies', label: 'Trade Studies' },
  { id: 'import',    label: 'Import' },
  { id: 'settings',  label: 'Settings' },
]

const MONITOR_MODE = import.meta.env.VITE_MONITOR_MODE === 'true'

export default function Topbar() {
  const { activePage, setActivePage } = useAppStore()
  // The monitor build only serves Alerts + Settings.
  const nav = MONITOR_MODE ? NAV.filter(n => n.id === 'alerts' || n.id === 'settings') : NAV

  return (
    <header className={styles.topbar}>
      <div className={styles.logo}>
        <span className={styles.dot} />
        EdgeLog{MONITOR_MODE ? ' Monitor' : ''}
      </div>
      <nav className={styles.nav}>
        {nav.map(n => (
          <button
            key={n.id}
            className={`${styles.navBtn} ${activePage === n.id ? styles.active : ''}`}
            onClick={() => setActivePage(n.id)}
          >
            {n.label}
          </button>
        ))}
      </nav>
      <div className={styles.spacer} />
    </header>
  )
}
