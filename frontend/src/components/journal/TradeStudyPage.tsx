import { useState, useRef, useEffect, useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  getTrades, createTrade, updateTrade, deleteTrade,
  getReplayData, getRaindropData, getStudyOptions,
  uploadScreenshot, deleteScreenshot, screenshotUrl,
  createCustomSetupType, deleteCustomSetupType, importCSV,
} from '../../services/api'
import { format, parseISO } from 'date-fns'
import styles from './ChartStudyPage.module.css'
import { createChart, CrosshairMode, IChartApi, Time, ISeriesApi, IPriceLine, MouseEventParams } from 'lightweight-charts'
import { useAppStore } from '../../store/appStore'
import { calcSMA, calcVWAP, calcBollinger, MinimalCandle, toTime } from '../../utils/chartMath'
import { ChartComment, AnnotationItem } from './ChartComment'
import { ChartMeasureTool, MeasurePoint } from './ChartMeasureTool'
import RaindropsChart, { VisibleRange } from '../replay/RaindropsChart'
import { TradeLedger } from './TradeLedger'

// ── Helpers ───────────────────────────────────────────────────────────────────
function toLocalDT(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

// ── Types ─────────────────────────────────────────────────────────────────────
interface Trade {
  id: string
  symbol: string
  side: string
  quantity: number
  entry_price: number
  exit_price: number | null
  entry_time: string
  exit_time: string | null
  gross_pnl: number | null
  net_pnl: number | null
  notes: string | null
  setup_type: string | null
  rating: number | null
  emotion_tag: string | null
  tags: string[]
  screenshots: string[]
  annotations: AnnotationItem[] | null
  commissions: number | null
}

const RATING_COLOR: Record<number, string> = { 1: '#993C1D', 2: '#BA7517', 3: '#BA7517', 4: '#0F6E56', 5: '#0F6E56' }
const RATING_BG: Record<number, string>    = { 1: '#FAECE7', 2: '#FAEEDA', 3: '#FAEEDA', 4: '#E1F5EE', 5: '#E1F5EE' }
const LINE_COLORS = ['#D85A30','#1D9E75','#7F77DD','#378ADD','#BA7517','#E8C84C','#E84C8B','#aaaaaa']

const CANDLE_FREQS = ['1min', '5min', '15min'] as const
const BUCKET_OPTIONS = [5, 10, 15, 30, 60] as const
type Freq = typeof CANDLE_FREQS[number]
type BucketSec = typeof BUCKET_OPTIONS[number]

// ── Setup Type Selector ───────────────────────────────────────────────────────
function SetupTypeSelector({
  value, onChange, options, customTypes,
}: { value: string; onChange: (v: string) => void; options: string[]; customTypes: string[] }) {
  const qc = useQueryClient()
  const [showAdd, setShowAdd] = useState(false)
  const [newType, setNewType] = useState('')
  const [managing, setManaging] = useState(false)

  const addMutation = useMutation({
    mutationFn: (name: string) => createCustomSetupType(name),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ['study-options'] }); onChange(data.name); setNewType(''); setShowAdd(false) },
  })
  const deleteMutation = useMutation({
    mutationFn: (name: string) => deleteCustomSetupType(name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['study-options'] }),
  })

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select className={styles.input} style={{ flex: 1 }} value={value} onChange={e => onChange(e.target.value)}>
          <option value="">—</option>
          {options.map(s => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
        </select>
        <button type="button" className={styles.chip} title="Add custom" onClick={() => { setShowAdd(v => !v); setManaging(false) }}>+</button>
        {customTypes.length > 0 && (
          <button type="button" className={styles.chip} title="Manage" onClick={() => { setManaging(v => !v); setShowAdd(false) }}>⚙</button>
        )}
      </div>
      {showAdd && (
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <input className={styles.input} placeholder="e.g. bull flag, orb" value={newType}
            onChange={e => setNewType(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && newType.trim()) addMutation.mutate(newType.trim()) }}
            autoFocus />
          <button type="button" className={styles.saveBtn} style={{ padding: '0 12px', fontSize: 13 }}
            onClick={() => { if (newType.trim()) addMutation.mutate(newType.trim()) }}
            disabled={!newType.trim() || addMutation.isPending}>
            {addMutation.isPending ? '…' : 'Add'}
          </button>
        </div>
      )}
      {managing && customTypes.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {customTypes.map(t => (
            <span key={t} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--bg-tertiary)', borderRadius: 6, padding: '2px 8px', fontSize: 12, color: 'var(--text-secondary)' }}>
              {t.replace(/_/g, ' ')}
              <button type="button" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#D85A30', fontSize: 13, lineHeight: 1 }}
                onClick={() => { if (confirm(`Delete setup type "${t.replace(/_/g, ' ')}"?`)) { deleteMutation.mutate(t); if (value === t) onChange('') } }}>✕</button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Trade Card ────────────────────────────────────────────────────────────────
function TradeCard({ trade, selected, onSelect }: { trade: Trade; selected: boolean; onSelect: () => void }) {
  const pnl = trade.net_pnl
  return (
    <button className={`${styles.card} ${selected ? styles.cardSelected : ''}`} onClick={onSelect}>
      <div className={styles.cardTop}>
        <span className={styles.cardSymbol}>{trade.symbol}</span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {trade.rating != null && (
            <span className={styles.ratingBadge} style={{ background: RATING_BG[trade.rating], color: RATING_COLOR[trade.rating] }}>
              {trade.rating}/5
            </span>
          )}
          <span className={styles.timeBadge} style={{ color: trade.side === 'long' ? '#1D9E75' : '#D85A30' }}>{trade.side}</span>
        </div>
      </div>
      {trade.setup_type && <div className={styles.cardSetup}>{trade.setup_type.replace(/_/g, ' ')}</div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className={styles.cardDate}>
          {(() => { try { return format(parseISO(trade.entry_time), 'MMM d, yyyy') } catch { return trade.entry_time } })()}
        </span>
        {pnl != null && (
          <span style={{ fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono)', color: pnl >= 0 ? '#1D9E75' : '#D85A30' }}>
            {pnl >= 0 ? '+' : ''}${Math.abs(pnl).toFixed(2)}
          </span>
        )}
      </div>
      {trade.screenshots.length > 0 && (
        <img src={screenshotUrl(trade.screenshots[0])} className={styles.cardThumb} alt="chart" />
      )}
      {trade.notes && <p className={styles.cardNotes}>{trade.notes.slice(0, 100)}{trade.notes.length > 100 ? '…' : ''}</p>}
    </button>
  )
}

// ── Trade Chart ───────────────────────────────────────────────────────────────
function TradeChart({ trade, tradeMode }: { trade: Trade; tradeMode: 'intraday' | 'multiday' }) {
  const qc = useQueryClient()
  const theme = useAppStore(s => s.theme)
  const chartContainerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const indicatorSeriesRef = useRef<ISeriesApi<'Line'>[]>([])
  const priceLinesRef = useRef<{ id: string; line: IPriceLine }[]>([])
  const [chartReady, setChartReady] = useState(false)

  const [freq, setFreq] = useState<Freq>('1min')
  const [forceRefresh, setForceRefresh] = useState(false)
  const [showSMA20, setShowSMA20] = useState(false)
  const [showSMA50, setShowSMA50] = useState(false)
  const [showVWAP, setShowVWAP] = useState(true)
  const [showBB, setShowBB] = useState(false)
  const [showVolume, setShowVolume] = useState(true)

  const [localAnnotations, setLocalAnnotations] = useState<AnnotationItem[]>([])
  const localAnnotationsRef = useRef<AnnotationItem[]>([])
  useEffect(() => { localAnnotationsRef.current = localAnnotations }, [localAnnotations])

  const [isAddingNote, setIsAddingNote] = useState(false)
  const isAddingNoteRef = useRef(false)
  const [isAddingLine, setIsAddingLine] = useState(false)
  const isAddingLineRef = useRef(false)
  const [isMeasuring, setIsMeasuring] = useState(false)
  const isMeasuringRef = useRef(false)
  const [isAddingTrade, setIsAddingTrade] = useState<'buy' | 'sell' | null>(null)
  const isAddingTradeRef = useRef<'buy' | 'sell' | null>(null)
  const [tradeForm, setTradeForm] = useState<{ side: 'buy' | 'sell'; price: number; time: any } | null>(null)
  const [tradeQty, setTradeQty] = useState('100')
  const [tradePrice, setTradePrice] = useState('')
  const [tradeTooltip, setTradeTooltip] = useState<{ x: number; y: number; side: string; qty: number; price: number } | null>(null)
  const [measureStart, setMeasureStart] = useState<MeasurePoint | null>(null)
  const measureStartRef = useRef<MeasurePoint | null>(null)
  const [measureEnd, setMeasureEnd] = useState<MeasurePoint | null>(null)
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null)
  const [contextMenu, setContextMenu] = useState<{ lineId: string; x: number; y: number; kind: 'line' | 'trade' } | null>(null)
  const [movingLineId, setMovingLineId] = useState<string | null>(null)
  const [tradeArrows, setTradeArrows] = useState<{ id: string; x: number; y: number; side: 'buy' | 'sell'; qty: number; price: number }[]>([])
  const [showLedger, setShowLedger] = useState(false)

  // Playback
  const [isPlaying, setIsPlaying] = useState(false)
  const [playbackIdx, setPlaybackIdx] = useState(0)
  const [playbackSpeed, setPlaybackSpeed] = useState(1)
  const playbackRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Raindrops
  const [showRaindrops, setShowRaindrops] = useState(false)
  const [bucketSeconds, setBucketSeconds] = useState<BucketSec>(30)
  const [visibleRange, setVisibleRange] = useState<VisibleRange | null>(null)

  // Init annotations
  useEffect(() => {
    const valid = (trade.annotations || []).filter((n: any) => n.type === 'target_line' || n.type === 'trade' || typeof n.anchorRatioX === 'number')
    setLocalAnnotations(valid)
  }, [trade.id, trade.annotations]) // eslint-disable-line

  const { data: replayData, isLoading, isFetching } = useQuery({
    queryKey: ['replay', trade.id, freq, forceRefresh],
    queryFn: () => getReplayData(trade.id, freq, forceRefresh),
    enabled: !!trade.id,
    staleTime: 60_000,
  })

  const { data: raindropData } = useQuery({
    queryKey: ['raindrops', trade.id, bucketSeconds],
    queryFn: () => getRaindropData(trade.id, bucketSeconds),
    enabled: !!trade.id && showRaindrops,
  })

  const candles: MinimalCandle[] = replayData?.candles ?? []

  const saveMutation = useMutation({
    mutationFn: (annotations: AnnotationItem[]) => updateTrade(trade.id, { annotations }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['trades-all'] }),
  })
  const updateLocalAndSave = (newList: AnnotationItem[]) => {
    setLocalAnnotations(newList)
    saveMutation.mutate(newList)
  }

  const isDark = useCallback(() => {
    if (theme === 'dark') return true
    if (theme === 'light') return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }, [theme])

  useEffect(() => {
    if (!chartRef.current) return
    const dk = isDark()
    chartRef.current.applyOptions({
      layout: { textColor: dk ? '#9e9e99' : '#6b6b67' },
      grid: {
        vertLines: { color: dk ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: dk ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      },
    })
  }, [theme, isDark])

  // Chart mount
  useEffect(() => {
    if (!chartContainerRef.current) return
    const dk = isDark()
    const chart = createChart(chartContainerRef.current, {
      width: chartContainerRef.current.clientWidth, height: 500,
      crosshair: { mode: CrosshairMode.Normal },
      layout: { background: { color: 'transparent' }, textColor: dk ? '#9e9e99' : '#6b6b67', attributionLogo: false },
      grid: {
        vertLines: { color: dk ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: dk ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      },
      timeScale: { timeVisible: true, secondsVisible: false },
    })
    chartRef.current = chart
    setChartReady(true)

    const onRangeChange = (range: { from: Time; to: Time } | null) => {
      if (range) setVisibleRange({ from: range.from as number, to: range.to as number })
    }
    chart.timeScale().subscribeVisibleTimeRangeChange(onRangeChange)
    const onResize = () => { if (chartContainerRef.current) chart.applyOptions({ width: chartContainerRef.current.clientWidth }) }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onRangeChange)
      chart.remove()
      chartRef.current = null; candleSeriesRef.current = null; volumeSeriesRef.current = null
      indicatorSeriesRef.current = []; setChartReady(false)
    }
  }, [trade.id]) // eslint-disable-line

  // Full render helper
  const renderFull = useCallback((candleSet: MinimalCandle[]) => {
    if (!candleSeriesRef.current || !chartRef.current || !candleSet.length) return
    if (!volumeSeriesRef.current) {
      const vs = chartRef.current.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume' })
      chartRef.current.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })
      volumeSeriesRef.current = vs
    }
    candleSeriesRef.current.setData(candleSet.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close })))
    if (showVolume) {
      volumeSeriesRef.current.setData(candleSet.map(c => ({
        time: toTime(c.timestamp), value: c.volume,
        color: c.close >= c.open ? 'rgba(29,158,117,0.4)' : 'rgba(216,90,48,0.4)',
      })))
    }
    indicatorSeriesRef.current.forEach(s => { try { chartRef.current?.removeSeries(s) } catch {} })
    indicatorSeriesRef.current = []
    const addLine = (data: any[], color: string, width = 1) => {
      const s = chartRef.current!.addLineSeries({ color, lineWidth: width as 1|2|3|4, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false })
      s.setData(data); indicatorSeriesRef.current.push(s)
    }
    if (showVWAP) addLine(calcVWAP(candleSet), '#7F77DD', 2)
    if (showSMA20 && candleSet.length >= 20) addLine(calcSMA(candleSet, 20), '#378ADD')
    if (showSMA50 && candleSet.length >= 50) addLine(calcSMA(candleSet, 50), '#BA7517')
    if (showBB && candleSet.length >= 20) {
      const { upper, mid, lower } = calcBollinger(candleSet)
      addLine(upper, 'rgba(216,90,48,0.5)'); addLine(mid, 'rgba(216,90,48,0.35)'); addLine(lower, 'rgba(216,90,48,0.5)')
    }
    chartRef.current.timeScale().fitContent()
  }, [showVWAP, showSMA20, showSMA50, showBB, showVolume])

  // Data sync
  useEffect(() => {
    if (!chartRef.current || !candles.length) return
    if (!candleSeriesRef.current) {
      candleSeriesRef.current = chartRef.current.addCandlestickSeries({ upColor: '#1D9E75', downColor: '#D85A30', borderUpColor: '#1D9E75', borderDownColor: '#D85A30', wickUpColor: '#1D9E75', wickDownColor: '#D85A30' })
    }
    setIsPlaying(false); setPlaybackIdx(candles.length)
    if (playbackRef.current) clearInterval(playbackRef.current)
    renderFull(candles)
  }, [replayData, showVWAP, showSMA20, showSMA50, showBB, showVolume]) // eslint-disable-line

  // Target lines
  useEffect(() => {
    if (!candleSeriesRef.current) return
    const series = candleSeriesRef.current
    const targetLines = localAnnotations.filter(n => n.type === 'target_line')
    priceLinesRef.current.forEach(item => { if (!targetLines.find(n => n.id === item.id)) { try { series.removePriceLine(item.line) } catch {} } })
    const currentLines: { id: string; line: IPriceLine }[] = []
    targetLines.forEach(item => {
      let existing = priceLinesRef.current.find(r => r.id === item.id)
      if (!existing && item.targetPrice !== undefined) {
        existing = { id: item.id, line: series.createPriceLine({ price: item.targetPrice, color: item.color ?? '#D85A30', lineWidth: item.lineWidth ?? 1, lineStyle: 1, axisLabelVisible: true, title: '' }) }
      }
      if (existing) { existing.line.applyOptions({ color: item.color ?? '#D85A30', lineWidth: item.lineWidth ?? 1 }); currentLines.push(existing) }
    })
    priceLinesRef.current = currentLines
  }, [localAnnotations, replayData])

  // Trade arrows — positions tracked via continuous RAF loop (same pattern as ChartComment)
  const prevArrowsRef = useRef<typeof tradeArrows>([])

  const recalcArrows = useCallback(() => {
    if (!chartRef.current || !candleSeriesRef.current) {
      if (prevArrowsRef.current.length > 0) { prevArrowsRef.current = []; setTradeArrows([]) }
      return
    }
    const ts = chartRef.current.timeScale(); const ps = candleSeriesRef.current
    const arr = localAnnotationsRef.current.filter(n => n.type === 'trade').map(t => {
      const x = ts.timeToCoordinate(t.anchorTime as Time)
      const y = ps.priceToCoordinate(t.anchorPrice ?? 0)
      if (x === null || y === null) return null
      return { id: t.id, x: x as number, y: y as number, side: t.side!, qty: t.quantity!, price: t.anchorPrice! }
    }).filter(Boolean) as typeof tradeArrows
    // Only re-render when positions shift ≥0.5px — avoids spurious renders every RAF tick
    const prev = prevArrowsRef.current
    const changed = arr.length !== prev.length || arr.some((a, i) =>
      a.id !== prev[i]?.id || Math.abs(a.x - prev[i].x) >= 0.5 || Math.abs(a.y - prev[i].y) >= 0.5
    )
    if (changed) { prevArrowsRef.current = arr; setTradeArrows(arr) }
  }, [])

  // Continuous RAF loop — catches time-zoom, price-axis drag, and scroll without relying on events
  useEffect(() => {
    if (!chartReady) return
    let rafId: number
    const loop = () => { recalcArrows(); rafId = requestAnimationFrame(loop) }
    rafId = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(rafId)
  }, [chartReady, recalcArrows])

  // Hover tooltip
  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current) return
    const chart = chartRef.current; const series = candleSeriesRef.current
    const handler = (param: MouseEventParams) => {
      if (!param.point) { setTradeTooltip(null); return }
      const ts = chart.timeScale()
      for (const t of localAnnotationsRef.current.filter(n => n.type === 'trade')) {
        if (t.anchorPrice === undefined || t.anchorTime === undefined) continue
        const y = series.priceToCoordinate(t.anchorPrice); const x = ts.timeToCoordinate(t.anchorTime as Time)
        if (y !== null && x !== null && Math.abs((param.point.y ?? 0) - y) <= 16 && Math.abs((param.point.x ?? 0) - (x as number)) <= 16) {
          setTradeTooltip({ x: (x as number) + 16, y: y - 40, side: t.side ?? 'buy', qty: t.quantity ?? 0, price: t.anchorPrice }); return
        }
      }
      setTradeTooltip(null)
    }
    chart.subscribeCrosshairMove(handler)
    return () => chart.unsubscribeCrosshairMove(handler)
  }, [chartReady, replayData])

  // Right-click
  useEffect(() => {
    const el = chartContainerRef.current
    if (!el || !chartReady) return
    const handler = (e: MouseEvent) => {
      if (!candleSeriesRef.current || !chartRef.current) return
      e.preventDefault()
      const rect = el.getBoundingClientRect(); const py = e.clientY - rect.top; const px = e.clientX - rect.left
      const ts = chartRef.current.timeScale()
      for (const t of localAnnotationsRef.current.filter(n => n.type === 'trade')) {
        if (t.anchorPrice === undefined || t.anchorTime === undefined) continue
        const tradeY = candleSeriesRef.current.priceToCoordinate(t.anchorPrice)
        const tradeX = ts.timeToCoordinate(t.anchorTime as Time)
        if (tradeY !== null && tradeX !== null && Math.abs(tradeY - py) <= 14 && Math.abs((tradeX as number) - px) <= 14) {
          setContextMenu({ lineId: t.id, x: px, y: py, kind: 'trade' }); return
        }
      }
      for (const line of localAnnotationsRef.current.filter(n => n.type === 'target_line')) {
        if (line.targetPrice === undefined) continue
        const lineY = candleSeriesRef.current.priceToCoordinate(line.targetPrice)
        if (lineY !== null && Math.abs(lineY - py) <= 6) { setContextMenu({ lineId: line.id, x: px, y: py, kind: 'line' }); return }
      }
      setContextMenu(null)
    }
    el.addEventListener('contextmenu', handler)
    return () => el.removeEventListener('contextmenu', handler)
  }, [chartReady])

  // Playback
  const stopPlayback = useCallback(() => { if (playbackRef.current) clearInterval(playbackRef.current); playbackRef.current = null; setIsPlaying(false) }, [])
  const startPlayback = useCallback(() => {
    if (!candleSeriesRef.current || candles.length === 0) return
    setIsPlaying(true)
    let idx = playbackIdx >= candles.length ? 1 : playbackIdx
    playbackRef.current = setInterval(() => {
      idx++; setPlaybackIdx(idx)
      const sl = candles.slice(0, idx)
      candleSeriesRef.current?.setData(sl.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close })))
      if (volumeSeriesRef.current && showVolume) {
        volumeSeriesRef.current.setData(sl.map(c => ({ time: toTime(c.timestamp), value: c.volume, color: c.close >= c.open ? 'rgba(29,158,117,0.4)' : 'rgba(216,90,48,0.4)' })))
      }
      if (idx >= candles.length) stopPlayback()
    }, Math.max(50, 400 / playbackSpeed))
  }, [candles, playbackIdx, playbackSpeed, showVolume, stopPlayback])
  useEffect(() => () => stopPlayback(), [stopPlayback])

  const handlePlayPause = () => { if (isPlaying) { stopPlayback(); return }; if (playbackIdx >= candles.length) setPlaybackIdx(0); startPlayback() }
  const handleReset = () => { stopPlayback(); setPlaybackIdx(candles.length); renderFull(candles) }
  const progress = candles.length > 0 ? Math.round((playbackIdx / candles.length) * 100) : 0

  // Mode toggles
  const clearAllModes = () => {
    setIsAddingNote(false); isAddingNoteRef.current = false
    setIsAddingLine(false); isAddingLineRef.current = false
    setIsMeasuring(false); isMeasuringRef.current = false
    setIsAddingTrade(null); isAddingTradeRef.current = null
    setMeasureStart(null); setMeasureEnd(null); measureStartRef.current = null
  }
  const toggleNoteMode    = () => { const n = !isAddingNote; clearAllModes(); if (n) { setIsAddingNote(true); isAddingNoteRef.current = true } }
  const toggleLineMode    = () => { const n = !isAddingLine; clearAllModes(); if (n) { setIsAddingLine(true); isAddingLineRef.current = true } }
  const toggleMeasureMode = () => { const n = !isMeasuring; clearAllModes(); if (n) { setIsMeasuring(true); isMeasuringRef.current = true } }
  const toggleTradeMode   = (side: 'buy' | 'sell') => { const a = isAddingTrade === side; clearAllModes(); if (!a) { setIsAddingTrade(side); isAddingTradeRef.current = side } }

  // Pointer handlers
  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isAddingNoteRef.current && !isAddingLineRef.current && !isMeasuringRef.current && !isAddingTradeRef.current && !movingLineId) return
    e.preventDefault(); e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect(); const px = e.clientX - rect.left; const py = e.clientY - rect.top
    if (movingLineId) {
      const newPrice = candleSeriesRef.current?.coordinateToPrice(py)
      if (newPrice !== null && newPrice !== undefined) updateLocalAndSave(localAnnotations.map(n => n.id === movingLineId ? { ...n, targetPrice: newPrice } : n))
      setMovingLineId(null); return
    }
    let anchorTime: any, anchorPrice: number | undefined
    if (chartRef.current && candleSeriesRef.current) {
      anchorTime = chartRef.current.timeScale().coordinateToTime(px as any) || undefined
      anchorPrice = candleSeriesRef.current.coordinateToPrice(py) || undefined
    }
    if (isAddingTradeRef.current) {
      if (anchorPrice !== undefined && anchorTime !== undefined) { setTradeForm({ side: isAddingTradeRef.current, price: anchorPrice, time: anchorTime }); setTradePrice(anchorPrice.toFixed(2)) }
      setIsAddingTrade(null); isAddingTradeRef.current = null; return
    }
    if (isMeasuringRef.current) {
      if (anchorPrice !== undefined && anchorTime !== undefined) { const pt = { time: anchorTime, price: anchorPrice }; setMeasureStart(pt); measureStartRef.current = pt; setMeasureEnd(pt) }
      return
    }
    if (isAddingLineRef.current) {
      if (anchorPrice !== undefined) updateLocalAndSave([...localAnnotations, { id: Math.random().toString(36).substring(2, 9), type: 'target_line' as const, targetPrice: anchorPrice }])
      setIsAddingLine(false); isAddingLineRef.current = false; return
    }
    updateLocalAndSave([...localAnnotations, { id: Math.random().toString(36).substring(2, 9), type: 'note', anchorRatioX: px / rect.width, anchorRatioY: py / rect.height, anchorTime, anchorPrice, bubbleOffsetX: 20, bubbleOffsetY: -80, text: '' }])
    setIsAddingNote(false); isAddingNoteRef.current = false
  }
  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect(); const px = e.clientX - rect.left; const py = e.clientY - rect.top
    if (movingLineId && candleSeriesRef.current) { const p = candleSeriesRef.current.coordinateToPrice(py); if (p !== null) priceLinesRef.current.find(r => r.id === movingLineId)?.line.applyOptions({ price: p }); return }
    if (isMeasuringRef.current && measureStartRef.current && chartRef.current && candleSeriesRef.current) {
      const at = chartRef.current.timeScale().coordinateToTime(px as any); const ap = candleSeriesRef.current.coordinateToPrice(py)
      if (at !== null && ap !== null) setMeasureEnd({ time: at, price: ap })
    }
  }
  const handleOverlayPointerUp = () => { if (isMeasuringRef.current && measureStartRef.current) measureStartRef.current = null }

  const anyTool = isAddingNote || isAddingLine || isMeasuring || isAddingTrade
  const dk = isDark()

  return (
    <div className={styles.field}>
      {/* Toolbar row 1: freq + refresh */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <label className={styles.label} style={{ margin: 0 }}>Chart</label>
        <div style={{ display: 'flex', gap: 4 }}>
          {CANDLE_FREQS.map(f => (
            <button key={f} className={`${styles.chip} ${freq === f ? styles.chipActive : ''}`}
              onClick={() => { setFreq(f); stopPlayback() }}>{f}</button>
          ))}
        </div>
        <button className={styles.chip} title="Refresh" onClick={() => { setForceRefresh(v => !v); stopPlayback() }} disabled={isFetching}>
          {isFetching ? '…' : '↻'}
        </button>
      </div>

      {/* Toolbar row 2: indicators + tools */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        {[
          { label: 'VWAP', active: showVWAP, toggle: () => setShowVWAP(v => !v) },
          { label: 'SMA 20', active: showSMA20, toggle: () => setShowSMA20(v => !v) },
          { label: 'SMA 50', active: showSMA50, toggle: () => setShowSMA50(v => !v) },
          { label: 'BB', active: showBB, toggle: () => setShowBB(v => !v) },
          { label: 'Vol', active: showVolume, toggle: () => setShowVolume(v => !v) },
        ].map(ind => (
          <button key={ind.label} className={`${styles.chip} ${ind.active ? styles.chipActive : ''}`} onClick={ind.toggle}>{ind.label}</button>
        ))}
        <div style={{ width: 1, background: 'var(--border)', margin: '0 4px' }} />
        <button className={`${styles.chip} ${isMeasuring ? styles.chipActive : ''}`} onClick={toggleMeasureMode}>{isMeasuring ? 'Exit Measure' : '📏 Measure'}</button>
        <button className={`${styles.chip} ${isAddingNote ? styles.chipActive : ''}`} onClick={toggleNoteMode}>{isAddingNote ? 'Cancel Note' : '+ Note'}</button>
        <button className={`${styles.chip} ${isAddingLine ? styles.chipActive : ''}`} onClick={toggleLineMode}>{isAddingLine ? 'Cancel Level' : '+ Level'}</button>
        <div style={{ width: 1, background: 'var(--border)', margin: '0 4px' }} />
        <button className={`${styles.chip} ${isAddingTrade === 'buy' ? styles.chipActive : ''}`}
          style={{ color: isAddingTrade === 'buy' ? '#1D9E75' : undefined, borderColor: isAddingTrade === 'buy' ? '#1D9E75' : undefined }}
          onClick={() => toggleTradeMode('buy')}>{isAddingTrade === 'buy' ? 'Click chart…' : '▲ Buy'}</button>
        <button className={`${styles.chip} ${isAddingTrade === 'sell' ? styles.chipActive : ''}`}
          style={{ color: isAddingTrade === 'sell' ? '#D85A30' : undefined, borderColor: isAddingTrade === 'sell' ? '#D85A30' : undefined }}
          onClick={() => toggleTradeMode('sell')}>{isAddingTrade === 'sell' ? 'Click chart…' : '▼ Sell'}</button>
        <button
          className={`${styles.chip} ${showLedger ? styles.chipActive : ''}`}
          onClick={() => setShowLedger(v => !v)}
          title="Toggle trade ledger"
        >📋 Trades</button>
        {localAnnotations.filter(n => n.type === 'target_line').map(line => (
          <div key={line.id} style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-tertiary)', padding: '2px 8px', borderRadius: 4, fontSize: 13, border: '1px solid var(--border)' }}>
            <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: line.color ?? '#D85A30', marginRight: 5, flexShrink: 0 }} />
            ${line.targetPrice?.toFixed(2)}
            <button onClick={() => updateLocalAndSave(localAnnotations.filter(n => n.id !== line.id))} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', marginLeft: 8, padding: 0 }}>✕</button>
          </div>
        ))}
      </div>

      {/* Trade ledger */}
      {showLedger && (
        <TradeLedger
          annotations={localAnnotations}
          tradeMode={tradeMode}
          onUpdate={(id, updates) => updateLocalAndSave(localAnnotations.map(n => n.id === id ? { ...n, ...updates } : n))}
          onDelete={id => updateLocalAndSave(localAnnotations.filter(n => n.id !== id))}
          onAdd={trade => updateLocalAndSave([...localAnnotations, { ...trade, id: Math.random().toString(36).substring(2, 9) }])}
        />
      )}

      {/* Chart annotation trade form */}
      {tradeForm && (() => {
        const accent = tradeForm.side === 'buy' ? '#1D9E75' : '#D85A30'
        const confirmTrade = () => {
          const qty = parseInt(tradeQty); const price = parseFloat(tradePrice)
          if (qty > 0 && price > 0) {
            updateLocalAndSave([...localAnnotations, { id: Math.random().toString(36).substring(2, 9), type: 'trade' as const, side: tradeForm.side, anchorTime: tradeForm.time, anchorPrice: price, quantity: qty }])
            setTradeForm(null)
          }
        }
        const onKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter') confirmTrade(); if (e.key === 'Escape') setTradeForm(null) }
        return (
          <>
            <div style={{ position: 'fixed', inset: 0, zIndex: 99 }} onClick={() => setTradeForm(null)} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, padding: '8px 12px', borderRadius: 6, background: tradeForm.side === 'buy' ? 'rgba(29,158,117,0.08)' : 'rgba(216,90,48,0.08)', border: `1px solid ${accent}`, position: 'relative', zIndex: 100 }}>
              <span style={{ fontWeight: 600, color: accent, fontSize: 13 }}>{tradeForm.side === 'buy' ? '▲ Buy' : '▼ Sell'}</span>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}>
                Qty<input type="number" value={tradeQty} onChange={e => setTradeQty(e.target.value)} onKeyDown={onKey} autoFocus min={1}
                  style={{ width: 70, padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: 12, fontFamily: 'var(--font-mono)' }} />
              </label>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}>
                Price<input type="number" step="0.01" value={tradePrice} onChange={e => setTradePrice(e.target.value)} onKeyDown={onKey}
                  style={{ width: 80, padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: 12, fontFamily: 'var(--font-mono)' }} />
              </label>
              <button className={styles.chip} style={{ color: accent, borderColor: accent }} onClick={confirmTrade}>Confirm</button>
              <button className={styles.chip} onClick={() => setTradeForm(null)}>Cancel</button>
            </div>
          </>
        )
      })()}

      {isLoading && <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 6 }}>Loading candle data…</div>}

      {/* Chart */}
      <div style={{ position: 'relative' }}>
        <div ref={chartContainerRef} style={{ borderRadius: 8, overflow: 'hidden', cursor: anyTool ? 'crosshair' : 'default', userSelect: 'none' }} />
        <div ref={el => { if (el && !overlayEl) setOverlayEl(el) }}
          style={{ position: 'absolute', inset: 0, cursor: movingLineId ? 'ns-resize' : anyTool ? 'crosshair' : 'default', zIndex: 5, pointerEvents: (anyTool || !!movingLineId) ? 'all' : 'none' }}
          onPointerDown={handleOverlayPointerDown} onPointerMove={handleOverlayPointerMove} onPointerUp={handleOverlayPointerUp}
        />
        {isMeasuring && measureStart && measureEnd && overlayEl && (
          <ChartMeasureTool startPoint={measureStart} endPoint={measureEnd} chart={chartRef.current} series={candleSeriesRef.current} containerEl={overlayEl} />
        )}
        {overlayEl && localAnnotations.filter(n => n.type !== 'target_line' && n.type !== 'trade').map(note => (
          <ChartComment key={note.id} note={note} chart={chartRef.current} series={candleSeriesRef.current} containerEl={overlayEl} isAddingNote={isAddingNote}
            onUpdate={(id, updates) => updateLocalAndSave(localAnnotations.map(n => n.id === id ? { ...n, ...updates } : n))}
            onDelete={id => updateLocalAndSave(localAnnotations.filter(n => n.id !== id))} />
        ))}

        {/* Trade arrows — tip aligned exactly to price coordinate */}
        {tradeArrows.map(a => (
          <div key={a.id} style={{
            position: 'absolute', left: a.x, top: a.y,
            transform: a.side === 'buy' ? 'translateX(-50%)' : 'translate(-50%, -100%)',
            pointerEvents: 'none', zIndex: 10,
          }}>
            <svg width="14" height="12" viewBox="0 0 14 12"
              style={{ display: 'block', overflow: 'visible', filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.5))' }}>
              {a.side === 'buy'
                ? <polygon points="7,0 14,12 0,12" fill="#1D9E75" stroke="rgba(0,0,0,0.7)" strokeWidth="1.5" strokeLinejoin="round" />
                : <polygon points="7,12 14,0 0,0" fill="#D85A30" stroke="rgba(0,0,0,0.7)" strokeWidth="1.5" strokeLinejoin="round" />
              }
            </svg>
          </div>
        ))}

        {/* Hover tooltip */}
        {tradeTooltip && (
          <div style={{ position: 'absolute', left: tradeTooltip.x, top: Math.max(0, tradeTooltip.y), zIndex: 20, pointerEvents: 'none', background: tradeTooltip.side === 'buy' ? '#1D9E75' : '#D85A30', color: '#fff', padding: '4px 8px', borderRadius: 4, fontSize: 11, fontWeight: 600, fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap', boxShadow: '0 2px 8px rgba(0,0,0,0.25)' }}>
            {tradeTooltip.side === 'buy' ? 'BUY' : 'SELL'} {tradeTooltip.qty} @ ${tradeTooltip.price.toFixed(2)}
          </div>
        )}

        {/* Right-click context menu */}
        {contextMenu && (() => {
          const item = localAnnotations.find(n => n.id === contextMenu.lineId)
          if (!item) return null
          const menuBtnStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '7px 12px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }
          const hi = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = 'var(--bg-secondary)' }
          const ho = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = 'none' }
          if (contextMenu.kind === 'trade') {
            return (<>
              <div style={{ position: 'fixed', inset: 0, zIndex: 99 }} onClick={() => setContextMenu(null)} onContextMenu={e => { e.preventDefault(); setContextMenu(null) }} />
              <div style={{ position: 'absolute', left: contextMenu.x, top: contextMenu.y, zIndex: 100, background: 'var(--bg-primary)', border: '0.5px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.2)', minWidth: 160, padding: '4px 0', fontSize: 13 }}>
                <div style={{ padding: '7px 12px', color: item.side === 'buy' ? '#1D9E75' : '#D85A30', fontWeight: 600, fontSize: 12, fontFamily: 'var(--font-mono)' }}>
                  {item.side === 'buy' ? '▲ BUY' : '▼ SELL'} {item.quantity} @ ${item.anchorPrice?.toFixed(2)}
                </div>
                <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />
                <button style={{ ...menuBtnStyle, color: '#D85A30' }} onMouseEnter={hi} onMouseLeave={ho}
                  onClick={() => { updateLocalAndSave(localAnnotations.filter(n => n.id !== item.id)); setContextMenu(null) }}>Delete trade</button>
              </div>
            </>)
          }
          const lineColor = item.color ?? '#D85A30'
          return (<>
            <div style={{ position: 'fixed', inset: 0, zIndex: 99 }} onClick={() => setContextMenu(null)} onContextMenu={e => { e.preventDefault(); setContextMenu(null) }} />
            <div style={{ position: 'absolute', left: contextMenu.x, top: contextMenu.y, zIndex: 100, background: 'var(--bg-primary)', border: '0.5px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.2)', minWidth: 176, padding: '4px 0', fontSize: 13 }}>
              <button style={{ ...menuBtnStyle, color: 'var(--text-primary)' }} onMouseEnter={hi} onMouseLeave={ho} onClick={() => { setMovingLineId(item.id); setContextMenu(null) }}>↕ Move line</button>
              <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />
              <div style={{ padding: '6px 12px' }}>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Color</div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {LINE_COLORS.map(c => (
                    <button key={c} style={{ width: 20, height: 20, borderRadius: '50%', background: c, cursor: 'pointer', border: lineColor === c ? '2px solid var(--text-primary)' : '2px solid transparent', outline: 'none' }}
                      onClick={() => updateLocalAndSave(localAnnotations.map(n => n.id === item.id ? { ...n, color: c } : n))} />
                  ))}
                </div>
              </div>
              <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />
              <div style={{ padding: '6px 12px' }}>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Thickness</div>
                <div style={{ display: 'flex', gap: 5 }}>
                  {([1, 2, 3, 4] as const).map(w => (
                    <button key={w} style={{ width: 32, height: 24, borderRadius: 4, cursor: 'pointer', background: (item.lineWidth ?? 1) === w ? 'var(--bg-secondary)' : 'none', border: `1px solid ${(item.lineWidth ?? 1) === w ? 'var(--border-md)' : 'var(--border)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      onClick={() => updateLocalAndSave(localAnnotations.map(n => n.id === item.id ? { ...n, lineWidth: w } : n))}>
                      <div style={{ width: 18, height: w, background: lineColor, borderRadius: 1 }} />
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />
              <button style={{ ...menuBtnStyle, color: '#D85A30' }} onMouseEnter={hi} onMouseLeave={ho}
                onClick={() => { updateLocalAndSave(localAnnotations.filter(n => n.id !== item.id)); setContextMenu(null) }}>Delete</button>
            </div>
          </>)
        })()}
      </div>

      {/* Playback bar */}
      {candles.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', marginTop: 4 }}>
          <button className={styles.chip} onClick={handlePlayPause} style={{ fontWeight: 600, minWidth: 32 }}>{isPlaying ? '⏸' : '▶'}</button>
          <button className={styles.chip} onClick={handleReset} title="Show full trade">⏮</button>
          <div style={{ flex: 1, height: 4, background: 'var(--border)', borderRadius: 2 }}>
            <div style={{ height: '100%', background: 'var(--green)', borderRadius: 2, width: `${progress}%`, transition: 'width 0.1s' }} />
          </div>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)', minWidth: 48, textAlign: 'right' }}>
            {playbackIdx < candles.length ? (() => { try { return format(parseISO(candles[Math.max(0, playbackIdx - 1)]?.timestamp ?? ''), 'HH:mm') } catch { return '' } })() : 'Full'}
          </span>
          <div style={{ display: 'flex', gap: 2 }}>
            {[0.5, 1, 2, 4, 8].map(s => (
              <button key={s} className={`${styles.chip} ${playbackSpeed === s ? styles.chipActive : ''}`}
                style={{ padding: '2px 6px', fontSize: 10 }} onClick={() => setPlaybackSpeed(s)}>{s}x</button>
            ))}
          </div>
        </div>
      )}

      {/* Raindrops */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
        <button className={`${styles.chip} ${showRaindrops ? styles.chipActive : ''}`} onClick={() => setShowRaindrops(v => !v)}>Raindrops</button>
        {showRaindrops && (
          <div style={{ display: 'flex', gap: 2 }}>
            {BUCKET_OPTIONS.map(s => (
              <button key={s} className={`${styles.chip} ${bucketSeconds === s ? styles.chipActive : ''}`}
                style={{ padding: '2px 6px', fontSize: 10 }} onClick={() => setBucketSeconds(s)}>{s}s</button>
            ))}
          </div>
        )}
      </div>
      {showRaindrops && raindropData?.raindrops?.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <RaindropsChart raindrops={raindropData.raindrops} visibleRange={visibleRange} bucketSeconds={bucketSeconds}
            entryTime={replayData?.entry_time} exitTime={replayData?.exit_time}
            entryPrice={replayData?.entry_price} exitPrice={replayData?.exit_price}
            side={replayData?.side} isDark={dk} />
        </div>
      )}
    </div>
  )
}

// ── New Trade Form ────────────────────────────────────────────────────────────
function NewTradeForm({ onClose }: { onClose: (id?: string) => void }) {
  const qc = useQueryClient()
  const [form, setForm] = useState({
    symbol: '',
    side: 'long' as 'long' | 'short',
    quantity: '',
    entry_price: '',
    exit_price: '',
    entry_time: toLocalDT(new Date()),
    exit_time: '',
    commissions: '',
  })
  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))

  const createMutation = useMutation({
    mutationFn: () => createTrade({
      symbol: form.symbol.toUpperCase(),
      side: form.side,
      quantity: parseFloat(form.quantity),
      entry_price: parseFloat(form.entry_price),
      exit_price: form.exit_price ? parseFloat(form.exit_price) : null,
      entry_time: new Date(form.entry_time).toISOString(),
      exit_time: form.exit_time ? new Date(form.exit_time).toISOString() : null,
      commissions: form.commissions ? parseFloat(form.commissions) : 0,
      import_source: 'manual',
    }),
    onSuccess: (data: any) => { qc.invalidateQueries({ queryKey: ['trades-all'] }); onClose(data.id) },
  })

  const valid = !!(form.symbol && form.quantity && form.entry_price && form.entry_time)

  return (
    <div className={styles.editor}>
      <div className={styles.editorHeader}>
        <span className={styles.editorTitle}>New trade</span>
        <button className={styles.closeBtn} onClick={() => onClose()}>✕</button>
      </div>
      <div className={styles.editorBody}>
        <div className={styles.editorLeft}>
          <div className={styles.row2}>
            <div className={styles.field}>
              <label className={styles.label}>Symbol</label>
              <input className={styles.input} value={form.symbol} onChange={e => set('symbol', e.target.value.toUpperCase())} placeholder="e.g. NVDA" autoFocus />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Side</label>
              <select className={styles.input} value={form.side} onChange={e => set('side', e.target.value)}>
                <option value="long">Long</option>
                <option value="short">Short</option>
              </select>
            </div>
          </div>
          <div className={styles.row2}>
            <div className={styles.field}>
              <label className={styles.label}>Quantity (shares)</label>
              <input className={styles.input} type="number" min={0} step={1} value={form.quantity} onChange={e => set('quantity', e.target.value)} placeholder="100" />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Commissions</label>
              <input className={styles.input} type="number" min={0} step={0.01} value={form.commissions} onChange={e => set('commissions', e.target.value)} placeholder="0.00" />
            </div>
          </div>
          <div className={styles.row2}>
            <div className={styles.field}>
              <label className={styles.label}>Entry price</label>
              <input className={styles.input} type="number" step={0.01} value={form.entry_price} onChange={e => set('entry_price', e.target.value)} placeholder="0.00" />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Exit price <span style={{ color: 'var(--text-tertiary)', fontWeight: 400 }}>(optional)</span></label>
              <input className={styles.input} type="number" step={0.01} value={form.exit_price} onChange={e => set('exit_price', e.target.value)} placeholder="0.00" />
            </div>
          </div>
          <div className={styles.row2}>
            <div className={styles.field}>
              <label className={styles.label}>Entry time</label>
              <input className={styles.input} type="datetime-local" value={form.entry_time} onChange={e => set('entry_time', e.target.value)} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Exit time <span style={{ color: 'var(--text-tertiary)', fontWeight: 400 }}>(optional)</span></label>
              <input className={styles.input} type="datetime-local" value={form.exit_time} onChange={e => set('exit_time', e.target.value)} />
            </div>
          </div>
          {createMutation.isError && (
            <div style={{ fontSize: 12, color: '#D85A30', padding: '6px 0' }}>
              {(createMutation.error as any)?.response?.data?.detail ?? 'Failed to create trade.'}
            </div>
          )}
          <div className={styles.editorFooter}>
            <button className={styles.saveBtn} onClick={() => createMutation.mutate()} disabled={!valid || createMutation.isPending}>
              {createMutation.isPending ? 'Creating…' : 'Create trade'}
            </button>
          </div>
        </div>
        <div className={styles.editorRight}>
          <p className={styles.hint}>Save the trade first, then the chart and annotation tools will be available.</p>
        </div>
      </div>
    </div>
  )
}

// ── Trade Editor ──────────────────────────────────────────────────────────────
function TradeEditor({ trade, options, onClose }: { trade: Trade; options: Record<string, string[]>; onClose: () => void }) {
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [screenshots, setScreenshots] = useState<string[]>(trade.screenshots ?? [])
  const [tradeMode, setTradeMode] = useState<'intraday' | 'multiday'>('intraday')
  const [importMsg, setImportMsg] = useState<string | null>(null)

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    try {
      const res = await importCSV(file, 'generic')
      setImportMsg(`✓ ${res.imported} imported${res.skipped ? `, ${res.skipped} skipped` : ''}`)
      qc.invalidateQueries({ queryKey: ['trades-all'] })
    } catch {
      setImportMsg('✕ Import failed — check file format')
    }
    setTimeout(() => setImportMsg(null), 4000)
  }

  const [form, setForm] = useState({
    notes: trade.notes ?? '',
    setup_type: trade.setup_type ?? '',
    rating: trade.rating ?? 0,
    emotion_tag: trade.emotion_tag ?? '',
  })
  const set = (k: string, v: string | number) => setForm(f => ({ ...f, [k]: v }))

  useEffect(() => { setScreenshots(trade.screenshots ?? []) }, [trade.id, trade.screenshots])
  useEffect(() => {
    setForm({ notes: trade.notes ?? '', setup_type: trade.setup_type ?? '', rating: trade.rating ?? 0, emotion_tag: trade.emotion_tag ?? '' })
  }, [trade.id])

  const saveMutation = useMutation({
    mutationFn: () => updateTrade(trade.id, form),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['trades-all'] }),
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteTrade(trade.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['trades-all'] }); onClose() },
  })

  const handleUpload = async (file: File) => {
    setUploading(true)
    try {
      const res = await uploadScreenshot(trade.id, file)
      setScreenshots(res.screenshots)
      qc.invalidateQueries({ queryKey: ['trades-all'] })
    } finally { setUploading(false) }
  }

  const handleDeleteScreenshot = async (path: string) => {
    const filename = path.split('/')[1]
    const res = await deleteScreenshot(trade.id, filename)
    setScreenshots(res.screenshots)
  }

  const pnl = trade.net_pnl
  const entryDate = (() => { try { return format(parseISO(trade.entry_time), 'MMM d, yyyy HH:mm') } catch { return trade.entry_time } })()

  return (
    <div className={styles.editor}>
      <div className={styles.editorHeader}>
        <span className={styles.editorTitle}>
          {trade.symbol} — {entryDate}
          {pnl != null && (
            <span style={{ marginLeft: 12, fontFamily: 'var(--font-mono)', fontWeight: 600, color: pnl >= 0 ? '#1D9E75' : '#D85A30' }}>
              {pnl >= 0 ? '+' : ''}${Math.abs(pnl).toFixed(2)}
            </span>
          )}
          <span style={{ marginLeft: 10, display: 'inline-flex', gap: 3 }}>
            {(['intraday', 'multiday'] as const).map(m => (
              <button key={m} type="button"
                className={styles.chip}
                style={{
                  fontSize: 10, padding: '1px 7px',
                  background:  tradeMode === m ? 'var(--text-primary)' : 'transparent',
                  color:       tradeMode === m ? 'var(--bg-primary)'   : 'var(--text-tertiary)',
                  borderColor: tradeMode === m ? 'var(--text-primary)' : undefined,
                  fontWeight:  tradeMode === m ? 600 : 400,
                }}
                onClick={() => setTradeMode(m)}>
                {m === 'intraday' ? 'Intraday' : 'Multi-day'}
              </button>
            ))}
          </span>
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className={styles.deleteBtn}
            onClick={() => { if (confirm('Delete this trade? This cannot be undone.')) deleteMutation.mutate() }}>
            Delete
          </button>
          <button className={styles.closeBtn} onClick={onClose}>✕</button>
        </div>
      </div>

      <div className={styles.editorBody}>
        <div className={styles.editorLeft}>
          {/* Trade summary */}
          <div className={styles.field}>
            <label className={styles.label}>Trade summary</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 12 }}>
              <div><span style={{ color: 'var(--text-tertiary)' }}>Side: </span>
                <span style={{ fontWeight: 500, color: trade.side === 'long' ? '#1D9E75' : '#D85A30' }}>{trade.side}</span></div>
              <div><span style={{ color: 'var(--text-tertiary)' }}>Qty: </span>
                <span style={{ fontWeight: 500 }}>{trade.quantity}</span></div>
              <div><span style={{ color: 'var(--text-tertiary)' }}>Entry: </span>
                <span style={{ fontWeight: 500, fontFamily: 'var(--font-mono)' }}>${trade.entry_price}</span></div>
              <div><span style={{ color: 'var(--text-tertiary)' }}>Exit: </span>
                <span style={{ fontWeight: 500, fontFamily: 'var(--font-mono)' }}>{trade.exit_price != null ? `$${trade.exit_price}` : '—'}</span></div>
            </div>
          </div>

          <div className={styles.row2}>
            <div className={styles.field}>
              <label className={styles.label}>Setup type</label>
              <SetupTypeSelector value={form.setup_type} onChange={v => set('setup_type', v)}
                options={options.setup_types ?? []} customTypes={options.custom_setup_types ?? []} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Emotion</label>
              <select className={styles.input} value={form.emotion_tag} onChange={e => set('emotion_tag', e.target.value)}>
                <option value="">—</option>
                {['disciplined', 'confident', 'hesitant', 'fomo', 'revenge', 'greedy', 'fearful', 'impatient'].map(em => (
                  <option key={em} value={em}>{em}</option>
                ))}
              </select>
            </div>
          </div>

          <div className={styles.field}>
            <label className={styles.label}>Rating</label>
            <div className={styles.chipRow}>
              {[1, 2, 3, 4, 5].map(r => (
                <button key={r} className={`${styles.chip} ${form.rating === r ? styles.chipActive : ''}`}
                  style={form.rating === r ? { background: RATING_BG[r], color: RATING_COLOR[r], borderColor: RATING_COLOR[r] } : {}}
                  onClick={() => set('rating', form.rating === r ? 0 : r)}>{r}</button>
              ))}
            </div>
          </div>

          <div className={styles.field}>
            <label className={styles.label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              Notes
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {importMsg && (
                  <span style={{ fontSize: 11, fontWeight: 400, color: importMsg.startsWith('✓') ? '#1D9E75' : '#D85A30' }}>
                    {importMsg}
                  </span>
                )}
                <input ref={importRef} type="file" accept=".csv,.xlsx,.xls" style={{ display: 'none' }} onChange={handleImport} />
                <button type="button" className={styles.chip} style={{ fontSize: 11, padding: '1px 8px' }}
                  title="Import trades from CSV or Excel (.csv, .xlsx)" onClick={() => importRef.current?.click()}>
                  ↑ Import trades
                </button>
              </span>
            </label>
            <textarea className={styles.textarea} rows={6}
              placeholder="Entry reasoning, execution quality, what worked, what didn't, lessons learned…"
              value={form.notes} onChange={e => set('notes', e.target.value)} />
          </div>

          <div className={styles.editorFooter}>
            <button className={styles.saveBtn} onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
              {saveMutation.isPending ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </div>

        <div className={styles.editorRight}>
          {/* Screenshots */}
          <div className={styles.field}>
            <label className={styles.label}>Screenshots</label>
            {screenshots.length > 0 && (
              <div className={styles.screenshotGrid}>
                {screenshots.map(path => (
                  <div key={path} className={styles.screenshotThumb}>
                    <img src={screenshotUrl(path)} alt="chart" onClick={() => setLightbox(screenshotUrl(path))} />
                    <button className={styles.screenshotDelete} onClick={() => handleDeleteScreenshot(path)}>✕</button>
                  </div>
                ))}
              </div>
            )}
            <div className={styles.uploadZone} onClick={() => fileRef.current?.click()}>
              <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
                onChange={e => { if (e.target.files?.[0]) handleUpload(e.target.files[0]) }} />
              <span>{uploading ? 'Uploading…' : '+ Drop chart screenshot here or click to upload'}</span>
            </div>
          </div>

          {/* Chart with all tools */}
          <TradeChart key={trade.id} trade={trade} tradeMode={tradeMode} />
        </div>
      </div>

      {lightbox && (
        <div className={styles.lightboxBg} onClick={() => setLightbox(null)}>
          <img src={lightbox} className={styles.lightboxImg} alt="chart" onClick={e => e.stopPropagation()} />
        </div>
      )}
    </div>
  )
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function TradeStudyPage() {
  const [selected, setSelected] = useState<Trade | null | 'new'>('new')
  const [filterSymbol, setFilterSymbol] = useState('')
  const [filterSetup, setFilterSetup] = useState('')
  const [filterRating, setFilterRating] = useState(0)

  const { data: tradesData, refetch } = useQuery({
    queryKey: ['trades-all', filterSymbol, filterSetup],
    queryFn: () => getTrades({ page_size: 200, ...(filterSymbol && { symbol: filterSymbol }) }),
  })

  const { data: options = {} } = useQuery({ queryKey: ['study-options'], queryFn: getStudyOptions })

  const trades: Trade[] = (tradesData?.trades ?? []).filter((t: Trade) => {
    if (filterSetup && t.setup_type !== filterSetup) return false
    if (filterRating && t.rating !== filterRating) return false
    return true
  })

  // After creating a trade, find it in the refreshed list and auto-select it
  const handleNewTradeCreated = async (id?: string) => {
    if (!id) { setSelected(trades[0] ?? 'new'); return }
    await refetch()
    // After refetch the trades-all query updates; find the new trade
    setSelected((prev) => {
      const freshTrades: Trade[] = tradesData?.trades ?? []
      return freshTrades.find(t => t.id === id) ?? 'new'
    })
  }

  // Keep selected trade in sync if refetched data changes (e.g. after save)
  useEffect(() => {
    if (selected && selected !== 'new') {
      const updated = trades.find(t => t.id === (selected as Trade).id)
      if (updated && JSON.stringify(updated) !== JSON.stringify(selected)) setSelected(updated)
    }
  }, [tradesData]) // eslint-disable-line

  return (
    <div className={styles.page}>
      <div className={styles.sidebar}>
        <div className={styles.sidebarTop}>
          <div className={styles.sidebarTitle}>Trade Studies</div>
          <button className={styles.newBtn} onClick={() => setSelected('new')}>+ New</button>
        </div>
        <div className={styles.filters}>
          <input className={styles.filterInput} placeholder="Symbol…" value={filterSymbol}
            onChange={e => setFilterSymbol(e.target.value.toUpperCase())} />
          <select className={styles.filterInput} value={filterSetup} onChange={e => setFilterSetup(e.target.value)}>
            <option value="">All setups</option>
            {(options.setup_types ?? []).map((s: string) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
          </select>
          <div className={styles.ratingFilter}>
            {[0, 1, 2, 3, 4, 5].map(r => (
              <button key={r}
                className={`${styles.chip} ${filterRating === r ? styles.chipActive : ''}`}
                style={r && filterRating === r ? { background: RATING_BG[r], color: RATING_COLOR[r], borderColor: RATING_COLOR[r] } : {}}
                onClick={() => setFilterRating(r)}>{r === 0 ? 'All' : `${r}`}</button>
            ))}
          </div>
        </div>
        <div className={styles.studyList}>
          {trades.length === 0 && (
            <div className={styles.empty}>No trades found. Click "+ New" to add one manually, or import from the Import page.</div>
          )}
          {trades.map((t: Trade) => (
            <TradeCard key={t.id} trade={t}
              selected={selected !== 'new' && (selected as Trade)?.id === t.id}
              onSelect={() => setSelected(t)} />
          ))}
        </div>
      </div>

      <div className={styles.main}>
        {selected === 'new' && <NewTradeForm onClose={handleNewTradeCreated} />}
        {selected && selected !== 'new' && (
          <TradeEditor key={(selected as Trade).id} trade={selected as Trade} options={options}
            onClose={() => setSelected('new')} />
        )}
        {!selected && <div className={styles.placeholder}>Select a trade or create a new one</div>}
      </div>
    </div>
  )
}
