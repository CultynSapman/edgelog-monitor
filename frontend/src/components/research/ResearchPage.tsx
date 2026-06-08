import { useState } from 'react'
import ScannerPanel from './ScannerPanel'
import WatchlistPanel from './WatchlistPanel'
import ResearchChart from './ResearchChart'
import StockDetailPanel from './StockDetailPanel'
import MacroPanel from './MacroPanel'
import styles from './ResearchPage.module.css'

type Tab = 'scanner' | 'watchlist' | 'macro'

const TABS: { id: Tab; label: string }[] = [
  { id: 'scanner', label: 'Scanner' },
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'macro', label: 'Macro' },
]

export default function ResearchPage() {
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>('SPY')
  const [activeTab, setActiveTab] = useState<Tab>('scanner')

  const tabBar = (
    <div className={styles.tabs}>
      {TABS.map(t => (
        <button
          key={t.id}
          className={`${styles.tab} ${activeTab === t.id ? styles.tabActive : ''}`}
          onClick={() => setActiveTab(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  )

  if (activeTab === 'macro') {
    return (
      <div className={styles.page}>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
          {tabBar}
          <MacroPanel />
        </div>
      </div>
    )
  }

  return (
    <div className={styles.page}>
      <div className={styles.leftPanel}>
        {tabBar}
        <div className={styles.tabContent}>
          {activeTab === 'scanner' ? (
            <ScannerPanel
              selectedSymbol={selectedSymbol}
              onSymbolSelect={setSelectedSymbol}
            />
          ) : (
            <WatchlistPanel
              selectedSymbol={selectedSymbol}
              onSymbolSelect={setSelectedSymbol}
            />
          )}
        </div>
      </div>
      <div className={styles.chartPanel}>
        <ResearchChart symbol={selectedSymbol} onSymbolChange={setSelectedSymbol} />
      </div>
      {selectedSymbol && (
        <StockDetailPanel symbol={selectedSymbol} />
      )}
    </div>
  )
}
