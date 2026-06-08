import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import Topbar from './components/shared/Topbar'
import Dashboard from './components/dashboard/Dashboard'
import ImportPage from './components/dashboard/ImportPage'
import AnalyticsPage from './components/dashboard/AnalyticsPage'
import WatchlistPage from './components/dashboard/WatchlistPage'
import ResearchPage from './components/research/ResearchPage'
import GapStudyPage from './components/research/GapStudyPage'
import GlossaryPage from './components/glossary/GlossaryPage'
import ThemeTrackerPage from './components/themes/ThemeTrackerPage'
import TradeTable from './components/journal/TradeTable'
import ChartStudyPage from './components/journal/ChartStudyPage'
import TradeStudyPage from './components/journal/TradeStudyPage'
import ApiKeysCard from './components/settings/ApiKeysCard'
import TestPushButton from './components/settings/TestPushButton'
import MonitorCard from './components/settings/MonitorCard'
import AdminTokenCard from './components/settings/AdminTokenCard'
import AlertsPage from './components/alerts/AlertsPage'
import { useAppStore } from './store/appStore'
import { getTrades } from './services/api'
import { getCacheCount, clearCache } from './utils/researchCache'

// The server-bundled monitor build trims the app to Alerts + Settings.
export const MONITOR_MODE = import.meta.env.VITE_MONITOR_MODE === 'true'

function JournalPage() {
  const { data } = useQuery({ queryKey: ['trades-all'], queryFn: () => getTrades({ page_size: 200 }) })
  return (
    <div style={{ padding: 24, maxWidth: 1400, margin: '0 auto' }}>
      <TradeTable trades={data?.trades ?? []} />
    </div>
  )
}

function SettingsPage() {
  const [cacheCount, setCacheCount] = useState(getCacheCount)

  return (
    <div style={{ padding: 32, maxWidth: 600, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ fontSize: 11, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
        Settings
      </div>
      <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 500, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          Appearance
          <div style={{ display: 'flex', gap: 6 }}>
            {['light', 'dark', 'system'].map(t => (
              <button
                key={t}
                onClick={() => useAppStore.getState().setTheme(t as any)}
                style={{
                  padding: '4px 12px', borderRadius: 4, border: '0.5px solid var(--border-md)',
                  background: useAppStore(s => s.theme) === t ? 'var(--bg-tertiary)' : 'transparent',
                  color: useAppStore(s => s.theme) === t ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontWeight: useAppStore(s => s.theme) === t ? 500 : 400,
                  fontSize: 12, textTransform: 'capitalize'
                }}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      </div>
      {MONITOR_MODE && <AdminTokenCard />}
      <ApiKeysCard />
      <ApiKeysCard
        category="notification"
        title="Notifications"
        description={<>Configure <strong>ntfy</strong> (topic + optional token) and/or <strong>Pushover</strong> (app token + user key) to receive price-alert pushes on your phone. Stored encrypted.</>}
        footer={<TestPushButton />}
      />
      {!MONITOR_MODE && <MonitorCard />}
      {!MONITOR_MODE && (<>
      <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 500 }}>AI Coach</div>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          Powered by <a href="https://ollama.com" target="_blank" rel="noreferrer" style={{ color: 'var(--green)' }}>Ollama</a> running locally.
          Pull the model with <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>ollama pull qwen2.5:7b</code>,
          then set <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>OLLAMA_MODEL</code> in
          your <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>.env</code> if you want a different model.
        </p>
      </div>
      <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 500 }}>Chart Studies</div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Default Context Days (T-x)</span>
          <input
            type="number"
            min={0}
            max={30}
            value={useAppStore(s => s.defaultContextDays)}
            onChange={(e) => useAppStore.getState().setDefaultContextDays(Number(e.target.value))}
            style={{ width: 60, padding: '4px 8px', borderRadius: 4, border: '1px solid var(--border-md)', background: 'var(--bg-tertiary)', color: 'var(--text-primary)', outline: 'none' }}
          />
        </div>
        <p style={{ fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.4, margin: 0 }}>
          The number of calendar days of market data to load before the actual study date to provide historical chart context (default: 1).
        </p>
      </div>
      <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 500 }}>Research Chart Cache</div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Max cached requests</span>
          <input
            type="number"
            min={0}
            max={500}
            value={useAppStore(s => s.researchCacheSize)}
            onChange={e => useAppStore.getState().setResearchCacheSize(Math.max(0, Math.min(500, Number(e.target.value))))}
            style={{ width: 70, padding: '4px 8px', borderRadius: 4, border: '1px solid var(--border-md)', background: 'var(--bg-tertiary)', color: 'var(--text-primary)', outline: 'none' }}
          />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Currently cached: <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{cacheCount}</span> / <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{useAppStore(s => s.researchCacheSize)}</span>
          </span>
          <button
            onClick={() => { clearCache(); setCacheCount(0) }}
            style={{ padding: '4px 12px', borderRadius: 4, border: '0.5px solid var(--border-md)', background: 'transparent', color: 'var(--text-secondary)', fontSize: 12, cursor: 'pointer' }}
          >
            Clear Cache
          </button>
        </div>
        <p style={{ fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.4, margin: 0 }}>
          Candle data is cached for 12 hours (FIFO). Set to 0 to disable. When the cache is full, new requests go directly to the API without being stored.
        </p>
      </div>
      <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 500 }}>Data</div>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          All data is stored in your local PostgreSQL instance in the <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>postgres_data</code> Docker volume.
          Back it up with: <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>docker exec edgelog_db pg_dump -U edgelog edgelog &gt; backup.sql</code>
        </p>
      </div>
      </>)}
    </div>
  )
}

export default function App() {
  const { activePage, theme } = useAppStore()

  useEffect(() => {
    const isSystemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (theme === 'dark' || (theme === 'system' && isSystemDark)) {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
    localStorage.setItem('theme', theme)
  }, [theme])

  useEffect(() => {
    const mm = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = (e: MediaQueryListEvent) => {
      if (useAppStore.getState().theme === 'system') {
        if (e.matches) document.documentElement.classList.add('dark')
        else document.documentElement.classList.remove('dark')
      }
    }
    mm.addEventListener('change', handler)
    return () => mm.removeEventListener('change', handler)
  }, [])

  const pages: Record<string, React.ReactNode> = {
    dashboard: <Dashboard />,
    watchlist: <WatchlistPage />,
    alerts:    <AlertsPage />,
    research:  <ResearchPage />,
    themes:    <ThemeTrackerPage />,
    journal:   <JournalPage />,
    studies:   <ChartStudyPage />,
    analytics: <AnalyticsPage />,
    'trade-studies': <TradeStudyPage />,
    gaps:      <GapStudyPage />,
    glossary:  <GlossaryPage />,
    import:    <ImportPage />,
    settings:  <SettingsPage />,
  }

  // Monitor build serves only Alerts + Settings; anything else falls back to Alerts.
  const effective = MONITOR_MODE && !['alerts', 'settings'].includes(activePage) ? 'alerts' : activePage

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <Topbar />
      <main style={{ flex: 1, overflow: (['trade-studies','research','themes','gaps','glossary'] as string[]).includes(effective) ? 'hidden' : 'auto' }}>
        {pages[effective] ?? (MONITOR_MODE ? <AlertsPage /> : <Dashboard />)}
      </main>
    </div>
  )
}
