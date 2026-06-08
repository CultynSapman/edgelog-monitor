import { useState, useEffect, useRef, useMemo, memo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  runScan, runAiScan, runMovers, addWatchlistItem, addWatchlistItemToList,
  getWatchlists, ScanFilters,
  listSavedScans, createSavedScan, deleteSavedScan,
} from '../../services/api'
import styles from './ScannerPanel.module.css'

interface ScanResult {
  symbol: string
  name: string | null
  price: number
  change_pct: number
  volume: number
  rel_volume: number
  range_pct: number
  gap_pct: number | null
  vwap: number | null
  market_cap: number | null
  cap_tier: string | null
  sector: string | null
  exchange: string | null
  industry: string | null
  dcr: number | null
  wcr: number | null
  ud_20: number | null
  adr_pct: number | null
  hi_52w: number | null
  lo_52w: number | null
  avg_vol_50d: number | null
  avg_dollar_vol_50d: number | null
  spread_pct: number | null
  premarket_change_pct: number | null
  premarket_vol: number | null
  float_shares: number | null
  has_news: boolean | null
  news_headline: string | null
  short_interest: number | null
  days_to_cover: number | null
}

interface Preset {
  id: string
  name: string
  filters: ScanFilters
}

type SortKey = 'symbol' | 'price' | 'change_pct' | 'rel_volume' | 'volume' | 'adr_pct' | 'gap_pct' | 'dcr' | 'wcr' | 'avg_dollar_vol_50d' | 'spread_pct' | 'premarket_change_pct' | 'float_shares' | 'days_to_cover'
type ColKey = 'price' | 'chg' | 'rvol' | 'vol' | 'adr' | 'gap' | 'spread' | 'pmchg' | 'float' | 'news' | 'dtc' | 'dcr' | 'wcr' | 'avgdvol' | 'sector'

interface Props {
  selectedSymbol: string | null
  onSymbolSelect: (symbol: string) => void
}

const UNIVERSES: { id: string; label: string; count: number }[] = [
  { id: 'dow30',     label: 'Dow 30',     count: 30  },
  { id: 'nasdaq100', label: 'NASDAQ 100', count: 100 },
  { id: 'sp500',     label: 'S&P 500',    count: 500 },
]

const AUTO_REFRESH_OPTIONS = [
  { label: 'Off', value: 0 },
  { label: '30s', value: 30 },
  { label: '1m',  value: 60 },
  { label: '2m',  value: 120 },
  { label: '5m',  value: 300 },
]

const ALL_COLS: { key: ColKey; label: string }[] = [
  { key: 'price',   label: 'Last' },
  { key: 'chg',    label: 'Chg%' },
  { key: 'rvol',   label: 'RVol' },
  { key: 'vol',    label: 'Vol' },
  { key: 'adr',    label: 'ADR%' },
  { key: 'gap',    label: 'Gap%' },
  { key: 'spread', label: 'Spread%' },
  { key: 'pmchg',  label: 'PM%' },
  { key: 'float',  label: 'Float' },
  { key: 'news',   label: 'News' },
  { key: 'dtc',    label: 'DTC' },
  { key: 'dcr',    label: 'DCR' },
  { key: 'wcr',    label: 'WCR' },
  { key: 'avgdvol', label: 'Avg$Vol' },
  { key: 'sector', label: 'Sector' },
]

const DEFAULT_COLS: Record<ColKey, boolean> = {
  price: true, chg: true, rvol: true, vol: true, adr: true, gap: false,
  spread: false, pmchg: false, float: false, news: false, dtc: false,
  dcr: true, wcr: false, avgdvol: false, sector: false,
}

// ── Module-level components (never recreated on parent re-render) ─────────────

const SymbolLogo = memo(function SymbolLogo({ symbol }: { symbol: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className={styles.logo}>
      {!failed ? (
        <img
          src={`https://assets.parqet.com/logos/symbol/${symbol}?format=svg`}
          onError={() => setFailed(true)}
          className={styles.logoImg}
          alt=""
        />
      ) : (
        <span className={styles.logoFallback}>{symbol[0]}</span>
      )}
    </div>
  )
})

interface SortHdrProps {
  col: SortKey
  label: string
  sortKey: SortKey
  sortAsc: boolean
  onSort: (key: SortKey) => void
}
const SortHdr = memo(function SortHdr({ col, label, sortKey, sortAsc, onSort }: SortHdrProps) {
  const active = sortKey === col
  return (
    <span
      className={`${styles.col} ${styles.sortHdr} ${active ? styles.sortActive : ''}`}
      onClick={() => onSort(col)}
    >
      {label}{active ? (sortAsc ? ' ↑' : ' ↓') : ''}
    </span>
  )
})

interface ResultRowProps {
  r: ScanResult
  selected: boolean
  visibleCols: Record<ColKey, boolean>
  onSelect: (symbol: string) => void
  onAdd: (symbol: string) => void
}
const ResultRow = memo(function ResultRow({ r, selected, visibleCols, onSelect, onAdd }: ResultRowProps) {
  return (
    <div
      className={`${styles.row} ${selected ? styles.rowSelected : ''}`}
      onClick={() => onSelect(r.symbol)}
      title={[r.name, r.sector].filter(Boolean).join(' · ')}
    >
      <SymbolLogo symbol={r.symbol} />
      <span className={`${styles.col} ${styles.symbol}`}>{r.symbol}</span>
      {visibleCols.price   && <span className={styles.col}>${r.price.toFixed(2)}</span>}
      {visibleCols.chg     && (
        <span className={`${styles.col} ${r.change_pct >= 0 ? styles.green : styles.red}`}>
          {r.change_pct >= 0 ? '+' : ''}{r.change_pct.toFixed(2)}%
        </span>
      )}
      {visibleCols.rvol    && <span className={styles.col}>{r.rel_volume.toFixed(1)}x</span>}
      {visibleCols.vol     && <span className={styles.col}>{fmtVol(r.volume)}</span>}
      {visibleCols.adr     && <span className={styles.col}>{(r.adr_pct ?? r.range_pct) != null ? (r.adr_pct ?? r.range_pct).toFixed(1) + '%' : '—'}</span>}
      {visibleCols.gap     && (
        <span className={`${styles.col} ${r.gap_pct != null && r.gap_pct >= 0 ? styles.green : styles.red}`}>
          {r.gap_pct != null ? (r.gap_pct >= 0 ? '+' : '') + r.gap_pct.toFixed(1) + '%' : '—'}
        </span>
      )}
      {visibleCols.spread  && <span className={styles.col}>{r.spread_pct != null ? r.spread_pct.toFixed(2) + '%' : '—'}</span>}
      {visibleCols.pmchg   && (
        <span className={`${styles.col} ${r.premarket_change_pct != null && r.premarket_change_pct >= 0 ? styles.green : styles.red}`}>
          {r.premarket_change_pct != null ? (r.premarket_change_pct >= 0 ? '+' : '') + r.premarket_change_pct.toFixed(1) + '%' : '—'}
        </span>
      )}
      {visibleCols.float   && <span className={styles.col}>{r.float_shares != null ? fmtVol(r.float_shares) : '—'}</span>}
      {visibleCols.news    && (
        <span className={styles.col} title={r.news_headline ?? ''}>{r.has_news ? '📰' : '—'}</span>
      )}
      {visibleCols.dtc     && <span className={styles.col}>{r.days_to_cover != null ? r.days_to_cover.toFixed(1) : '—'}</span>}
      {visibleCols.dcr     && <span className={styles.col}>{r.dcr != null ? r.dcr + '%' : '—'}</span>}
      {visibleCols.wcr     && <span className={styles.col}>{r.wcr != null ? r.wcr + '%' : '—'}</span>}
      {visibleCols.avgdvol && <span className={styles.col}>{r.avg_dollar_vol_50d != null ? fmtVol(r.avg_dollar_vol_50d) : '—'}</span>}
      {visibleCols.sector  && <span className={`${styles.col} ${styles.sectorCol}`}>{r.sector || '—'}</span>}
      <span className={styles.colAdd}>
        <button
          className={styles.addBtn}
          title="Add to watchlist"
          onClick={e => { e.stopPropagation(); onAdd(r.symbol) }}
        >
          +
        </button>
      </span>
    </div>
  )
})

function isMarketOpen(): boolean {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(now)
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? ''
  const weekday = get('weekday')
  const hour = parseInt(get('hour'))
  const minute = parseInt(get('minute'))
  if (['Sat', 'Sun'].includes(weekday)) return false
  const totalMin = hour * 60 + minute
  return totalMin >= 9 * 60 + 30 && totalMin < 16 * 60
}

function today() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function fmtVol(v: number | null): string {
  if (v == null) return '—'
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(1) + 'M'
  if (v >= 1_000) return (v / 1_000).toFixed(0) + 'K'
  return String(v)
}

export default function ScannerPanel({ selectedSymbol, onSymbolSelect }: Props) {
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<'manual' | 'ai'>('manual')
  const [filters, setFilters] = useState<ScanFilters>({})
  const [aiPrompt, setAiPrompt] = useState('')
  const [results, setResults] = useState<ScanResult[]>([])
  const [aiDescription, setAiDescription] = useState('')
  const [lastRun, setLastRun] = useState<Date | null>(null)
  const [isRunning, setIsRunning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [scanProgress, setScanProgress] = useState<{ progress: number; message: string } | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(0)
  const [addPopover, setAddPopover] = useState<{ symbol: string; notes: string } | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('rel_volume')
  const [sortAsc, setSortAsc] = useState(false)
  const autoRefreshTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const scanAbortRef    = useRef<AbortController | null>(null)

  // Saved scans (server-side; migrates any legacy localStorage presets once)
  const [presets, setPresets] = useState<Preset[]>([])
  const [showPresetInput, setShowPresetInput] = useState(false)
  const [presetName, setPresetName] = useState('')

  async function refreshPresets() {
    try { setPresets(await listSavedScans()) } catch { /* backend not ready */ }
  }

  useEffect(() => {
    (async () => {
      let scans: Preset[] = []
      try { scans = await listSavedScans() } catch { return }
      // One-time migration of legacy localStorage presets → server
      try {
        const legacy = JSON.parse(localStorage.getItem('scanner-presets') ?? '[]') as Preset[]
        if (scans.length === 0 && legacy.length > 0) {
          for (const p of legacy) { try { await createSavedScan(p.name, p.filters) } catch { /* skip */ } }
          localStorage.removeItem('scanner-presets')
          scans = await listSavedScans()
        }
      } catch { /* ignore */ }
      setPresets(scans)
    })()
  }, [])

  async function savePreset() {
    if (!presetName.trim()) return
    try { await createSavedScan(presetName.trim(), filters); await refreshPresets() } catch { /* ignore */ }
    setPresetName('')
    setShowPresetInput(false)
  }

  function loadPreset(preset: Preset) {
    setFilters(preset.filters)
  }

  async function deletePreset(id: string) {
    try { await deleteSavedScan(id); setPresets(prev => prev.filter(p => p.id !== id)) } catch { /* ignore */ }
  }

  // Column visibility (localStorage)
  const [visibleCols, setVisibleCols] = useState<Record<ColKey, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('scanner-cols') ?? 'null') ?? DEFAULT_COLS } catch { return DEFAULT_COLS }
  })
  const [showColMenu, setShowColMenu] = useState(false)

  useEffect(() => {
    localStorage.setItem('scanner-cols', JSON.stringify(visibleCols))
  }, [visibleCols])

  async function doScan() {
    if (mode === 'ai' && !aiPrompt.trim()) return

    // Cancel any previous in-flight scan before starting a new one
    scanAbortRef.current?.abort()
    const abort = new AbortController()
    scanAbortRef.current = abort

    setScanError(null)
    setIsRunning(true)
    setScanProgress(null)

    try {
      if (mode === 'manual') {
        const data = await runScan(filters)
        setResults(data.results ?? [])
        setAiDescription('')
        setLastRun(new Date())
      } else {
        // AI scan — streamed SSE so we can show real progress (relative URL → nginx)
        const resp = await fetch('/api/research/scan/ai', {
          method: 'POST',
          signal: abort.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: aiPrompt }),
        })
        if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`)

        const reader = resp.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''

        // Ticker that slowly animates the bar while waiting for Polygon (~30→85%)
        let tickInterval: ReturnType<typeof setInterval> | null = null
        let tickProg = 30

        const startTick = (from: number, to: number, label: string) => {
          if (tickInterval) clearInterval(tickInterval)
          tickProg = from
          tickInterval = setInterval(() => {
            tickProg = Math.min(tickProg + 1, to - 1)
            setScanProgress({ progress: tickProg, message: label })
          }, 400)  // +1% every 400ms → looks alive without overshooting
        }
        const stopTick = () => {
          if (tickInterval) { clearInterval(tickInterval); tickInterval = null }
        }

        while (true) {
          const { done, value } = await reader.read()
          if (done) { stopTick(); break }
          buf += decoder.decode(value, { stream: true })

          // SSE frames are separated by \n\n
          const frames = buf.split('\n\n')
          buf = frames.pop() ?? ''   // keep any incomplete frame

          for (const frame of frames) {
            const line = frame.split('\n').find(l => l.startsWith('data: '))
            if (!line) continue
            try {
              const event = JSON.parse(line.slice(6))
              if (event.stage === 'error') {
                stopTick()
                setScanError(event.message ?? 'Scan failed')
              } else if (event.stage === 'done') {
                stopTick()
                setResults(event.results ?? [])
                // Show description + active filters as a compact summary
                const filterSummary = event.filters
                  ? Object.entries(event.filters as Record<string, unknown>)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join(', ')
                  : ''
                setAiDescription(
                  [event.description, filterSummary ? `[${filterSummary}]` : '']
                    .filter(Boolean).join(' — ')
                )
                setLastRun(new Date())
                setScanProgress({ progress: 100, message: 'Complete' })
              } else if (event.stage === 'thinking') {
                // Animate while Ollama builds filters (8 → 28%)
                startTick(event.progress ?? 8, 28, event.message ?? 'Building filters...')
              } else if (event.stage === 'fetching') {
                // Animate while Polygon fetch runs (30 → 60%)
                startTick(event.progress ?? 30, 60, event.message ?? 'Fetching market snapshot...')
              } else {
                stopTick()
                setScanProgress({ progress: event.progress ?? 0, message: event.message ?? '' })
              }
            } catch { /* malformed frame, skip */ }
          }
        }
      }
    } catch (err: unknown) {
      // AbortError is intentional (unmount / new scan started) — don't show an error
      if (err instanceof DOMException && err.name === 'AbortError') return
      const e = err as { response?: { data?: { detail?: string } }; message?: string }
      setScanError(e?.response?.data?.detail ?? e?.message ?? 'Scan failed')
    } finally {
      setIsRunning(false)
      setTimeout(() => setScanProgress(null), 600)  // brief pause so 100% is visible
    }
  }

  useEffect(() => {
    if (autoRefreshTimer.current) clearInterval(autoRefreshTimer.current)
    if (autoRefresh > 0) {
      autoRefreshTimer.current = setInterval(() => {
        if (isMarketOpen()) doScan()
      }, autoRefresh * 1000)
    }
    return () => { if (autoRefreshTimer.current) clearInterval(autoRefreshTimer.current) }
  }, [autoRefresh, mode, filters, aiPrompt]) // eslint-disable-line react-hooks/exhaustive-deps

  // Abort any in-flight AI scan when the component unmounts (page refresh / nav away)
  useEffect(() => {
    return () => { scanAbortRef.current?.abort() }
  }, [])

  // Target watchlist for add actions ('daily' = today's daily list, else a list id)
  const { data: watchlists } = useQuery({ queryKey: ['watchlists'], queryFn: getWatchlists })
  const [targetList, setTargetList] = useState<string>('daily')

  const addToTarget = (symbol: string, notes: string) =>
    targetList === 'daily'
      ? addWatchlistItem({ target_date: today(), symbol, setup_type: '', notes })
      : addWatchlistItemToList(targetList, { symbol, setup_type: '', notes })

  const invalidateWatchlists = () => {
    queryClient.invalidateQueries({ queryKey: ['watchlist'] })
    queryClient.invalidateQueries({ queryKey: ['watchlist-items'] })
    queryClient.invalidateQueries({ queryKey: ['watchlists'] })
  }

  const addMutation = useMutation({
    mutationFn: ({ symbol, notes }: { symbol: string; notes: string }) => addToTarget(symbol, notes),
    onSuccess: () => { invalidateWatchlists(); setAddPopover(null) },
  })

  const bulkAddMutation = useMutation({
    mutationFn: async (symbols: string[]) => {
      for (const symbol of symbols) {
        try { await addToTarget(symbol, '') } catch { /* skip duplicates / failures */ }
      }
    },
    onSuccess: invalidateWatchlists,
  })

  async function doMovers(direction: 'gainers' | 'losers') {
    scanAbortRef.current?.abort()
    setScanError(null); setIsRunning(true); setScanProgress(null)
    try {
      const data = await runMovers(direction, 50)
      setResults(data.results ?? [])
      setAiDescription(`Top ${direction} today`)
      setLastRun(new Date())
    } catch (err: unknown) {
      const e = err as { response?: { data?: { detail?: string } }; message?: string }
      setScanError(e?.response?.data?.detail ?? e?.message ?? 'Movers fetch failed')
    } finally {
      setIsRunning(false)
    }
  }

  function setFilter(key: keyof ScanFilters, value: string) {
    const num = parseFloat(value)
    setFilters(prev => ({
      ...prev,
      [key]: value === '' ? undefined : isNaN(num) ? value : num,
    }))
  }

  function setAboveVwap(value: string) {
    setFilters(prev => ({
      ...prev,
      above_vwap: value === 'above' ? true : value === 'below' ? false : undefined,
    }))
  }

  function handleSort(key: SortKey) {
    if (sortKey === key) setSortAsc(a => !a)
    else { setSortKey(key); setSortAsc(false) }
  }

  const sorted = useMemo(() => [...results].sort((a, b) => {
    const av = (a as unknown as Record<string, unknown>)[sortKey] ?? (sortAsc ? Infinity : -Infinity)
    const bv = (b as unknown as Record<string, unknown>)[sortKey] ?? (sortAsc ? Infinity : -Infinity)
    if (typeof av === 'string') return sortAsc ? av.localeCompare(bv as string) : (bv as string).localeCompare(av)
    return sortAsc ? (av as number) - (bv as number) : (bv as number) - (av as number)
  }), [results, sortKey, sortAsc])

  return (
    <div className={styles.panel}>
      {/* Mode toggle */}
      <div className={styles.modeRow}>
        <button
          className={`${styles.modeBtn} ${mode === 'manual' ? styles.modeActive : ''}`}
          onClick={() => setMode('manual')}
        >
          Manual
        </button>
        <button
          className={`${styles.modeBtn} ${mode === 'ai' ? styles.modeActive : ''}`}
          onClick={() => setMode('ai')}
        >
          AI
        </button>
        <div className={styles.refreshRow}>
          {AUTO_REFRESH_OPTIONS.map(o => (
            <button
              key={o.value}
              className={`${styles.refreshBtn} ${autoRefresh === o.value ? styles.refreshActive : ''}`}
              onClick={() => setAutoRefresh(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {/* Presets bar */}
      {presets.length > 0 || mode === 'manual' ? (
        <div className={styles.presetsBar}>
          {presets.map(p => (
            <div key={p.id} className={styles.presetChip}>
              <span onClick={() => loadPreset(p)}>{p.name}</span>
              <button onClick={() => deletePreset(p.id)} className={styles.presetDel}>×</button>
            </div>
          ))}
          {mode === 'manual' && !showPresetInput && (
            <button className={styles.savePresetBtn} onClick={() => setShowPresetInput(true)}>
              + Save
            </button>
          )}
          {showPresetInput && (
            <div className={styles.presetInputRow}>
              <input
                className={styles.presetInput}
                placeholder="Preset name..."
                value={presetName}
                onChange={e => setPresetName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') savePreset(); if (e.key === 'Escape') setShowPresetInput(false) }}
                autoFocus
              />
              <button className={styles.presetConfirm} onClick={savePreset}>✓</button>
              <button className={styles.presetCancel} onClick={() => setShowPresetInput(false)}>✕</button>
            </div>
          )}
        </div>
      ) : null}

      {/* Universe filter */}
      <div className={styles.universeRow}>
        <span className={styles.universeLabel}>Universe</span>
        <button
          className={`${styles.universeBtn} ${!filters.universe ? styles.universeBtnActive : ''}`}
          onClick={() => setFilters(prev => { const f = { ...prev }; delete f.universe; return f })}
        >
          All
        </button>
        {UNIVERSES.map(u => (
          <button
            key={u.id}
            className={`${styles.universeBtn} ${filters.universe === u.id ? styles.universeBtnActive : ''}`}
            onClick={() => setFilters(prev => ({ ...prev, universe: prev.universe === u.id ? undefined : u.id }))}
            title={`Restrict scan to ${u.label} (${u.count} symbols)`}
          >
            {u.label}
          </button>
        ))}
      </div>

      {/* Quick movers presets */}
      <div className={styles.universeRow}>
        <span className={styles.universeLabel}>Movers</span>
        <button className={styles.universeBtn} onClick={() => doMovers('gainers')} disabled={isRunning} title="Today's top gainers">
          Gainers
        </button>
        <button className={styles.universeBtn} onClick={() => doMovers('losers')} disabled={isRunning} title="Today's top losers">
          Losers
        </button>
      </div>

      {/* Filters / AI prompt */}
      {mode === 'manual' ? (
        <div className={styles.filters}>

          {/* ── Symbol / Listing ── */}
          <div className={styles.filterSection}>Symbol / Listing</div>
          <div className={styles.filterRow}>
            <label>Symbol</label>
            <input placeholder="contains..." value={filters.symbol_contains ?? ''} onChange={e => setFilter('symbol_contains', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>Exchange</label>
            <select value={filters.exchange ?? ''} onChange={e => setFilter('exchange', e.target.value)}>
              <option value="">Any</option>
              <option value="NASDAQ">NASDAQ</option>
              <option value="NYSE">NYSE</option>
              <option value="AMEX">AMEX</option>
            </select>
          </div>
          <div className={styles.filterRow}>
            <label>Cap</label>
            <select value={filters.market_cap_tier ?? ''} onChange={e => setFilter('market_cap_tier', e.target.value)}>
              <option value="">Any</option>
              <option value="micro">Micro (&lt;300M)</option>
              <option value="small">Small (300M–2B)</option>
              <option value="mid">Mid (2B–10B)</option>
              <option value="large">Large (10B–200B)</option>
              <option value="mega">Mega (&gt;200B)</option>
            </select>
          </div>
          <div className={styles.filterRow}>
            <label>Sector</label>
            <input placeholder="e.g. Technology" value={filters.sector ?? ''} onChange={e => setFilter('sector', e.target.value)} />
          </div>

          {/* ── Price & Change ── */}
          <div className={styles.filterSection}>Price &amp; Change</div>
          <div className={styles.filterRow}>
            <label>Price</label>
            <input type="number" placeholder="min" value={filters.price_min ?? ''} onChange={e => setFilter('price_min', e.target.value)} />
            <span>–</span>
            <input type="number" placeholder="max" value={filters.price_max ?? ''} onChange={e => setFilter('price_max', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>Chg%</label>
            <input type="number" placeholder="min" value={filters.change_pct_min ?? ''} onChange={e => setFilter('change_pct_min', e.target.value)} />
            <span>–</span>
            <input type="number" placeholder="max" value={filters.change_pct_max ?? ''} onChange={e => setFilter('change_pct_max', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>Gap%</label>
            <input type="number" placeholder="min" value={filters.gap_pct_min ?? ''} onChange={e => setFilter('gap_pct_min', e.target.value)} />
            <span>–</span>
            <input type="number" placeholder="max" value={filters.gap_pct_max ?? ''} onChange={e => setFilter('gap_pct_max', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>vs VWAP</label>
            <select
              value={filters.above_vwap === true ? 'above' : filters.above_vwap === false ? 'below' : ''}
              onChange={e => setAboveVwap(e.target.value)}
            >
              <option value="">Any</option>
              <option value="above">Above VWAP</option>
              <option value="below">Below VWAP</option>
            </select>
          </div>

          {/* ── Volume & Liquidity ── */}
          <div className={styles.filterSection}>Volume &amp; Liquidity</div>
          <div className={styles.filterRow}>
            <label>RVol ≥</label>
            <input type="number" placeholder="e.g. 1.5" value={filters.rel_volume_min ?? ''} onChange={e => setFilter('rel_volume_min', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>Vol ≥</label>
            <input type="number" placeholder="e.g. 500000" value={filters.volume_min ?? ''} onChange={e => setFilter('volume_min', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>Avg$Vol ≥</label>
            <input type="number" placeholder="e.g. 5000000" value={filters.avg_dollar_vol_min ?? ''} onChange={e => setFilter('avg_dollar_vol_min', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>Spread% ≤</label>
            <input type="number" placeholder="e.g. 0.5" value={filters.spread_pct_max ?? ''} onChange={e => setFilter('spread_pct_max', e.target.value)} />
          </div>

          {/* ── Premarket ── */}
          <div className={styles.filterSection}>Premarket</div>
          <div className={styles.filterRow}>
            <label>PM Chg% ≥</label>
            <input type="number" placeholder="e.g. 2" value={filters.premarket_change_min ?? ''} onChange={e => setFilter('premarket_change_min', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>PM Vol ≥</label>
            <input type="number" placeholder="e.g. 50000" value={filters.premarket_vol_min ?? ''} onChange={e => setFilter('premarket_vol_min', e.target.value)} />
          </div>

          {/* ── Technical ── */}
          <div className={styles.filterSection}>Technical</div>
          <div className={styles.filterRow}>
            <label>ADR% ≥</label>
            <input type="number" placeholder="e.g. 3" value={filters.adr_pct_min ?? ''} onChange={e => setFilter('adr_pct_min', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>MA above</label>
            <input type="number" placeholder="e.g. 50" value={filters.ma_above ?? ''} onChange={e => setFilter('ma_above', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>MA below</label>
            <input type="number" placeholder="e.g. 200" value={filters.ma_below ?? ''} onChange={e => setFilter('ma_below', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>52w Hi ≤%</label>
            <input type="number" placeholder="e.g. 10" value={filters.near_52w_high_pct ?? ''} onChange={e => setFilter('near_52w_high_pct', e.target.value)} />
          </div>

          {/* ── Quality ── */}
          <div className={styles.filterSection}>Quality <span className={styles.filterSectionNote}>(≤50 results)</span></div>
          <div className={styles.filterRow}>
            <label>DCR%</label>
            <input type="number" placeholder="min" value={filters.dcr_min ?? ''} onChange={e => setFilter('dcr_min', e.target.value)} />
            <span>–</span>
            <input type="number" placeholder="max" value={filters.dcr_max ?? ''} onChange={e => setFilter('dcr_max', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>WCR% ≥</label>
            <input type="number" placeholder="e.g. 60" value={filters.wcr_min ?? ''} onChange={e => setFilter('wcr_min', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>Float</label>
            <input type="number" placeholder="min" value={filters.float_min ?? ''} onChange={e => setFilter('float_min', e.target.value)} />
            <span>–</span>
            <input type="number" placeholder="max" value={filters.float_max ?? ''} onChange={e => setFilter('float_max', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>DTC ≥</label>
            <input type="number" placeholder="days to cover" value={filters.days_to_cover_min ?? ''} onChange={e => setFilter('days_to_cover_min', e.target.value)} />
          </div>
          <div className={styles.filterRow}>
            <label>News</label>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={filters.has_news === true}
                onChange={e => setFilters(prev => ({ ...prev, has_news: e.target.checked ? true : undefined }))}
              />
              Catalyst in last 48h
            </label>
          </div>

        </div>
      ) : (
        <div className={styles.aiSection}>
          <textarea
            className={styles.aiPrompt}
            placeholder="Describe what you're scanning for... e.g. large cap tech with high relative volume breaking out"
            value={aiPrompt}
            onChange={e => setAiPrompt(e.target.value)}
            rows={4}
          />
        </div>
      )}

      <div className={styles.scanActions}>
        <button className={styles.scanBtn} onClick={doScan} disabled={isRunning}>
          {isRunning ? 'Scanning...' : 'Scan'}
        </button>
        {lastRun && (
          <span className={styles.lastRun}>
            {lastRun.toLocaleTimeString()}
          </span>
        )}
        {results.length > 0 && (
          <span className={styles.resultCount}>{results.length} results</span>
        )}
        {results.length > 0 && (
          <>
            <select
              className={styles.colMenuBtn}
              value={targetList}
              onChange={e => setTargetList(e.target.value)}
              title="Which watchlist to add to"
            >
              <option value="daily">Daily</option>
              {watchlists?.filter(l => l.kind === 'static').map(l => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
            <button
              className={styles.colMenuBtn}
              onClick={() => bulkAddMutation.mutate(sorted.map(r => r.symbol))}
              disabled={bulkAddMutation.isPending}
              title="Add all results to the selected watchlist"
            >
              {bulkAddMutation.isPending ? 'Adding…' : `+ Add all (${results.length})`}
            </button>
          </>
        )}
        {/* Column visibility toggle */}
        <div className={styles.colMenuWrap}>
          <button
            className={styles.colMenuBtn}
            onClick={() => setShowColMenu(v => !v)}
            title="Show/hide columns"
          >
            ⋮ Cols
          </button>
          {showColMenu && (
            <>
              <div className={styles.colMenuDropdown}>
                {ALL_COLS.map(c => (
                  <label key={c.key} className={styles.colMenuRow}>
                    <input
                      type="checkbox"
                      checked={visibleCols[c.key] ?? true}
                      onChange={e => setVisibleCols(prev => ({ ...prev, [c.key]: e.target.checked }))}
                    />
                    {c.label}
                  </label>
                ))}
              </div>
              <div style={{ position: 'fixed', inset: 0, zIndex: 9 }} onClick={() => setShowColMenu(false)} />
            </>
          )}
        </div>
      </div>

      {scanError && (
        <div className={styles.scanError}>{scanError}</div>
      )}

      {scanProgress && (
        <div className={styles.progressWrap}>
          <div className={styles.progressHeader}>
            <span className={styles.progressMsg}>{scanProgress.message}</span>
            <span className={styles.progressPct}>{scanProgress.progress}%</span>
          </div>
          <div className={styles.progressTrack}>
            <div
              className={styles.progressBar}
              style={{ width: `${scanProgress.progress}%` }}
            />
          </div>
        </div>
      )}

      {aiDescription && (
        <div className={styles.aiDesc}>{aiDescription}</div>
      )}

      {/* Results table */}
      <div className={styles.resultsHeader}>
        <span className={styles.logoCol} />
        <SortHdr col="symbol"           label="Symbol"   sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />
        {visibleCols.price   && <SortHdr col="price"             label="Last"     sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.chg     && <SortHdr col="change_pct"        label="Chg%"     sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.rvol    && <SortHdr col="rel_volume"        label="RVol"     sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.vol     && <SortHdr col="volume"            label="Vol"      sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.adr     && <SortHdr col="adr_pct"           label="ADR%"     sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.gap     && <SortHdr col="gap_pct"           label="Gap%"     sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.spread  && <SortHdr col="spread_pct"        label="Spread%"  sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.pmchg   && <SortHdr col="premarket_change_pct" label="PM%"   sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.float   && <SortHdr col="float_shares"      label="Float"    sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.news    && <span className={styles.col}>News</span>}
        {visibleCols.dtc     && <SortHdr col="days_to_cover"     label="DTC"      sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.dcr     && <SortHdr col="dcr"               label="DCR"      sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.wcr     && <SortHdr col="wcr"               label="WCR"      sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.avgdvol && <SortHdr col="avg_dollar_vol_50d" label="Avg$Vol" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} />}
        {visibleCols.sector  && <span className={styles.col}>Sector</span>}
        <span className={styles.colAdd} />
      </div>
      <div className={styles.results}>
        {sorted.length === 0 && !isRunning && (
          <div className={styles.empty}>Run a scan to see results</div>
        )}
        {sorted.map(r => (
          <ResultRow
            key={r.symbol}
            r={r}
            selected={selectedSymbol === r.symbol}
            visibleCols={visibleCols}
            onSelect={onSymbolSelect}
            onAdd={(symbol) => setAddPopover({ symbol, notes: '' })}
          />
        ))}
      </div>

      {/* Add to watchlist popover */}
      {addPopover && (
        <div className={styles.popoverOverlay} onClick={() => setAddPopover(null)}>
          <div className={styles.popover} onClick={e => e.stopPropagation()}>
            <div className={styles.popoverTitle}>
              Add {addPopover.symbol} to {targetList === 'daily' ? 'Daily' : (watchlists?.find(l => l.id === targetList)?.name ?? 'Watchlist')}
            </div>
            <textarea
              className={styles.popoverNotes}
              placeholder="Notes (optional)"
              value={addPopover.notes}
              onChange={e => setAddPopover(p => p ? { ...p, notes: e.target.value } : null)}
              rows={3}
            />
            <div className={styles.popoverActions}>
              <button className={styles.popoverCancel} onClick={() => setAddPopover(null)}>Cancel</button>
              <button
                className={styles.popoverConfirm}
                onClick={() => addMutation.mutate({ symbol: addPopover.symbol, notes: addPopover.notes })}
              >
                Add
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
