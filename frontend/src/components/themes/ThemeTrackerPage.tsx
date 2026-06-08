import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getThemeTracker, getThemeHoldings } from '../../services/api'
import styles from './ThemeTrackerPage.module.css'

// ── Types ─────────────────────────────────────────────────────────────────────

type SortCol = 'today' | 'week1' | 'month1' | 'month3' | 'ytd'
type HoldSortCol = 'today' | 'dollar_vol' | 'adr'

interface ThemeGroup {
  symbol: string
  name: string
  today: number | null
  week1: number | null
  month1: number | null
  month3: number | null
  ytd: number | null
}

interface IndexItem extends ThemeGroup {
  label: string
}

interface ThemeData {
  groups: ThemeGroup[]
  indices: IndexItem[]
}

interface HoldingRow {
  symbol: string
  dollar_vol: number
  adr: number | null
  today: number | null
}

interface HoldingsData {
  symbol: string
  holdings: HoldingRow[]
  count: number
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const COL_LABELS: { key: SortCol; label: string }[] = [
  { key: 'today',  label: 'Today' },
  { key: 'week1',  label: '1W' },
  { key: 'month1', label: '1M' },
  { key: 'month3', label: '3M' },
  { key: 'ytd',    label: 'YTD' },
]

const INDEX_ORDER = ['DOW', 'NASDAQ', 'S&P 500', 'RUSSELL']

function fmtVol(v: number): string {
  if (v >= 1_000_000_000) return `$${(v / 1_000_000_000).toFixed(1)}B`
  if (v >= 1_000_000)     return `$${Math.round(v / 1_000_000)}M`
  if (v >= 1_000)         return `$${Math.round(v / 1_000)}K`
  return `$${v}`
}

function MiniBar({ value, colMax }: { value: number | null; colMax: number }) {
  if (value === null || colMax === 0) return null
  const width = Math.min((Math.abs(value) / colMax) * 48, 48)
  const color = value >= 0 ? 'var(--green)' : 'var(--red)'
  return <span className={styles.bar} style={{ width, backgroundColor: color }} />
}

function PctCell({ value, colMax }: { value: number | null; colMax: number }) {
  if (value === null) {
    return <span className={styles.colVal}><span style={{ color: 'var(--text-tertiary)' }}>—</span></span>
  }
  return (
    <span className={styles.colVal}>
      <MiniBar value={value} colMax={colMax} />
      <span className={value >= 0 ? styles.green : styles.red}>
        {value >= 0 ? '+' : ''}{value.toFixed(2)}%
      </span>
    </span>
  )
}

function SortBtn({ label, col, sortCol, sortAsc, onSort }: {
  label: string; col: string; sortCol: string; sortAsc: boolean; onSort: (c: any) => void
}) {
  const active = sortCol === col
  return (
    <button
      className={`${styles.sortBtn} ${active ? styles.sortBtnActive : ''}`}
      onClick={() => onSort(col)}
    >
      {label}
      <span style={{ opacity: active ? 1 : 0.3 }}>{active ? (sortAsc ? '▲' : '▼') : '▼'}</span>
    </button>
  )
}

function SkeletonRows({ cols = 6 }: { cols?: number }) {
  return (
    <div className={styles.skeleton}>
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className={styles.skeletonRow}>
          {Array.from({ length: cols }).map((_, j) => (
            <div key={j} className={styles.skeletonCell} style={{ flex: j === 0 ? 1.5 : 1 }} />
          ))}
        </div>
      ))}
    </div>
  )
}

// ── Index bar (shared between views) ─────────────────────────────────────────

function IndexBar({ indices }: { indices: IndexItem[] }) {
  const sorted = INDEX_ORDER
    .map(label => indices.find(i => i.label === label))
    .filter(Boolean) as IndexItem[]

  return (
    <div className={styles.header}>
      <div className={styles.indexBar}>
        {sorted.map(idx => (
          <div key={idx.label} className={styles.indexItem}>
            <span className={styles.indexLabel}>{idx.label}</span>
            <span className={idx.today !== null && idx.today >= 0 ? styles.green : styles.red}>
              {idx.today !== null ? `${idx.today >= 0 ? '+' : ''}${idx.today.toFixed(2)}%` : '—'}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Holdings drill-down view ──────────────────────────────────────────────────

function HoldingsView({ symbol, name, onBack }: {
  symbol: string; name: string; onBack: () => void
}) {
  const [sortCol, setSortCol] = useState<HoldSortCol>('today')
  const [sortAsc, setSortAsc]  = useState(false)

  const { data, isLoading } = useQuery<HoldingsData>({
    queryKey: ['theme-holdings', symbol],
    queryFn: () => getThemeHoldings(symbol),
    staleTime: 5 * 60 * 1000,
  })

  function handleSort(col: HoldSortCol) {
    if (col === sortCol) setSortAsc(a => !a)
    else { setSortCol(col); setSortAsc(false) }
  }

  const holdings = data?.holdings ?? []
  const colMax = Math.max(...holdings.map(h => Math.abs(h.today ?? 0)), 0.001)

  const sorted = [...holdings].sort((a, b) => {
    const av = a[sortCol] ?? -Infinity
    const bv = b[sortCol] ?? -Infinity
    return sortAsc ? av - bv : bv - av
  })

  return (
    <div className={styles.drillContent}>
      {/* Drill header */}
      <div className={styles.drillHeader}>
        <button className={styles.backBtn} onClick={onBack}>‹</button>
        <span className={styles.drillTitle}>{name}</span>
        {data && <span className={styles.drillCount}>({data.count})</span>}
      </div>

      {/* Table */}
      <div className={styles.table}>
        <div className={styles.thead}>
          <div className={styles.headerRow}>
            <span className={`${styles.colName} ${styles.colNameSm}`}
              style={{ color: 'var(--text-tertiary)', fontSize: 11, fontWeight: 500 }}>
              Ticker
            </span>
            <SortBtn label="$Vol" col="dollar_vol" sortCol={sortCol} sortAsc={sortAsc} onSort={handleSort} />
            <SortBtn label="ADR"  col="adr"         sortCol={sortCol} sortAsc={sortAsc} onSort={handleSort} />
            <SortBtn label="Today" col="today"       sortCol={sortCol} sortAsc={sortAsc} onSort={handleSort} />
          </div>
        </div>

        {isLoading ? <SkeletonRows cols={4} /> : sorted.map(h => (
          <div key={h.symbol} className={styles.row}>
            <span className={`${styles.colName} ${styles.colNameSm}`}>
              <span className={styles.holdTicker}>{h.symbol}</span>
            </span>
            <span className={styles.colVal}>
              <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>
                {h.dollar_vol ? fmtVol(h.dollar_vol) : '—'}
              </span>
            </span>
            <span className={styles.colVal}>
              <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>
                {h.adr != null ? `${h.adr.toFixed(1)}%` : '—'}
              </span>
            </span>
            <span className={styles.colVal}>
              <MiniBar value={h.today} colMax={colMax} />
              {h.today != null
                ? <span className={h.today >= 0 ? styles.green : styles.red}>
                    {h.today >= 0 ? '+' : ''}{h.today.toFixed(2)}%
                  </span>
                : <span style={{ color: 'var(--text-tertiary)' }}>—</span>
              }
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function ThemeTrackerPage() {
  const [sortCol, setSortCol] = useState<SortCol>('month1')
  const [sortAsc, setSortAsc] = useState(false)
  const [drilldown, setDrilldown] = useState<{ symbol: string; name: string } | null>(null)

  const { data, isLoading } = useQuery<ThemeData>({
    queryKey: ['theme-tracker'],
    queryFn: getThemeTracker,
    staleTime: 5 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
  })

  function handleSort(col: SortCol) {
    if (col === sortCol) setSortAsc(a => !a)
    else { setSortCol(col); setSortAsc(false) }
  }

  const groups  = data?.groups  ?? []
  const indices = data?.indices ?? []

  const colMaxes: Record<SortCol, number> = {
    today:  Math.max(...groups.map(g => Math.abs(g.today  ?? 0)), 0.001),
    week1:  Math.max(...groups.map(g => Math.abs(g.week1  ?? 0)), 0.001),
    month1: Math.max(...groups.map(g => Math.abs(g.month1 ?? 0)), 0.001),
    month3: Math.max(...groups.map(g => Math.abs(g.month3 ?? 0)), 0.001),
    ytd:    Math.max(...groups.map(g => Math.abs(g.ytd    ?? 0)), 0.001),
  }

  const sorted = [...groups].sort((a, b) => {
    const av = a[sortCol] ?? -Infinity
    const bv = b[sortCol] ?? -Infinity
    return sortAsc ? av - bv : bv - av
  })

  return (
    <div className={styles.page}>
      {/* Index bar always visible */}
      <IndexBar indices={indices} />

      {drilldown ? (
        <HoldingsView
          symbol={drilldown.symbol}
          name={drilldown.name}
          onBack={() => setDrilldown(null)}
        />
      ) : (
        <div className={styles.table}>
          {/* Sticky header */}
          <div className={styles.thead}>
            <div className={styles.headerRow}>
              <span className={styles.colName}
                style={{ color: 'var(--text-tertiary)', fontSize: 11, fontWeight: 500 }}>
                Group
              </span>
              {COL_LABELS.map(({ key, label }) => (
                <SortBtn key={key} label={label} col={key} sortCol={sortCol} sortAsc={sortAsc} onSort={handleSort} />
              ))}
            </div>
          </div>

          {/* Body */}
          {isLoading ? <SkeletonRows /> : sorted.map(group => (
            <div
              key={group.symbol}
              className={`${styles.row} ${styles.rowClickable}`}
              onClick={() => setDrilldown({ symbol: group.symbol, name: group.name })}
            >
              <span className={styles.colName}>{group.name}</span>
              <PctCell value={group.today}  colMax={colMaxes.today} />
              <PctCell value={group.week1}  colMax={colMaxes.week1} />
              <PctCell value={group.month1} colMax={colMaxes.month1} />
              <PctCell value={group.month3} colMax={colMaxes.month3} />
              <PctCell value={group.ytd}    colMax={colMaxes.ytd} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
