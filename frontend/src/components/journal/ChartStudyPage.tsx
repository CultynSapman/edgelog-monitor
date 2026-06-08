import { useState, useRef, useEffect, useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getStudies, createStudy, updateStudy, deleteStudy, getStudyOptions, uploadStudyScreenshot, deleteStudyScreenshot, studyScreenshotUrl, createCustomSetupType, deleteCustomSetupType, getStudyCandles, getResearchCandles, importCSV } from '../../services/api'
import { format, parseISO, subDays } from 'date-fns'
import { GapZone, computeGapZones, drawGapZones } from '../../utils/gapZones'
import styles from './ChartStudyPage.module.css'
import { createChart, CrosshairMode, IChartApi, Time, ISeriesApi, IPriceLine, MouseEventParams } from 'lightweight-charts'
import { useAppStore } from '../../store/appStore'
import { calcSMA, calcVWAP, MinimalCandle, toTime } from '../../utils/chartMath'
import { ChartComment, AnnotationItem } from './ChartComment'
import { ChartMeasureTool, MeasurePoint } from './ChartMeasureTool'
import StudyReplayChart from './StudyReplayChart'
import { TradeLedger } from './TradeLedger'

function toLocalDT(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

interface Study {
  id: string
  symbol: string
  study_date: string
  timeframe?: string
  setup_type?: string
  notes?: string
  what_to_watch?: string
  outcome?: string
  tags: string[]
  screenshots: string[]
  annotations?: any[]
  context_days?: number
  rating?: string
  created_at: string
}

const RATING_COLOR: Record<string, string> = { A: '#0F6E56', B: '#BA7517', C: '#993C1D' }
const RATING_BG: Record<string, string>    = { A: '#E1F5EE', B: '#FAEEDA', C: '#FAECE7' }

// ── Custom Setup Type Selector ────────────────────────────────────────────────
function SetupTypeSelector({
  value, onChange, options, customTypes
}: {
  value: string
  onChange: (v: string) => void
  options: string[]
  customTypes: string[]
}) {
  const qc = useQueryClient()
  const [showAddInput, setShowAddInput] = useState(false)
  const [newType, setNewType] = useState('')
  const [managing, setManaging] = useState(false)

  const addMutation = useMutation({
    mutationFn: (name: string) => createCustomSetupType(name),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['study-options'] })
      onChange(data.name)
      setNewType('')
      setShowAddInput(false)
    }
  })

  const deleteMutation = useMutation({
    mutationFn: (name: string) => deleteCustomSetupType(name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['study-options'] })
  })

  const handleAdd = () => {
    const trimmed = newType.trim()
    if (trimmed) addMutation.mutate(trimmed)
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select
          className={styles.input}
          style={{ flex: 1 }}
          value={value}
          onChange={e => onChange(e.target.value)}
        >
          <option value="">—</option>
          {options.map((s: string) => (
            <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
          ))}
        </select>
        <button
          type="button"
          className={styles.chip}
          title="Add custom setup type"
          onClick={() => { setShowAddInput(v => !v); setManaging(false) }}
        >+</button>
        {customTypes.length > 0 && (
          <button
            type="button"
            className={styles.chip}
            title="Manage custom types"
            onClick={() => { setManaging(v => !v); setShowAddInput(false) }}
          >⚙</button>
        )}
      </div>

      {showAddInput && (
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <input
            className={styles.input}
            placeholder="e.g. bull flag, opening range break"
            value={newType}
            onChange={e => setNewType(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleAdd() }}
            autoFocus
          />
          <button
            type="button"
            className={styles.saveBtn}
            style={{ padding: '0 12px', fontSize: 13 }}
            onClick={handleAdd}
            disabled={!newType.trim() || addMutation.isPending}
          >
            {addMutation.isPending ? '…' : 'Add'}
          </button>
        </div>
      )}

      {managing && customTypes.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {customTypes.map(t => (
            <span
              key={t}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                background: 'var(--surface-2, #f3f4f6)', borderRadius: 6,
                padding: '2px 8px', fontSize: 12, color: 'var(--text-2, #555)'
              }}
            >
              {t.replace(/_/g, ' ')}
              <button
                type="button"
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#D85A30', fontSize: 13, lineHeight: 1 }}
                onClick={() => {
                  if (confirm(`Delete setup type "${t.replace(/_/g, ' ')}"?`)) {
                    deleteMutation.mutate(t)
                    if (value === t) onChange('')
                  }
                }}
              >✕</button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function StudyCard({ study, onSelect, selected }: { study: Study; onSelect: () => void; selected: boolean }) {
  return (
    <button className={`${styles.card} ${selected ? styles.cardSelected : ''}`} onClick={onSelect}>
      <div className={styles.cardTop}>
        <span className={styles.cardSymbol}>{study.symbol}</span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {study.rating && (
            <span className={styles.ratingBadge} style={{ background: RATING_BG[study.rating], color: RATING_COLOR[study.rating] }}>
              {study.rating}
            </span>
          )}
          {study.timeframe && <span className={styles.timeBadge}>{study.timeframe}</span>}
        </div>
      </div>
      {study.setup_type && <div className={styles.cardSetup}>{study.setup_type.replace(/_/g, ' ')}</div>}
      <div className={styles.cardDate}>{format(parseISO(study.study_date), 'MMM d, yyyy')}</div>
      {study.screenshots.length > 0 && (
        <img src={studyScreenshotUrl(study.screenshots[0])} className={styles.cardThumb} alt="chart" />
      )}
      {study.notes && <p className={styles.cardNotes}>{study.notes.slice(0, 100)}{study.notes.length > 100 ? '…' : ''}</p>}
    </button>
  )
}

// ── Study Chart Component ────────────────────────────────────────────────────
const STUDY_FREQS = ['1min', '5min', '15min', 'daily'] as const
type StudyFreq = typeof STUDY_FREQS[number]

const LINE_COLORS = ['#D85A30','#1D9E75','#7F77DD','#378ADD','#BA7517','#E8C84C','#E84C8B','#aaaaaa']

function StudyChart({ study, onAnnotationsChange, tradeMode }: {
  study: Study
  onAnnotationsChange?: (a: AnnotationItem[]) => void
  tradeMode: 'intraday' | 'multiday'
}) {
  const qc = useQueryClient()
  const theme = useAppStore(s => s.theme)
  const chartContainerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const indicatorSeriesRef = useRef<ISeriesApi<'Line'>[]>([])
  const studyRef = useRef(study)
  const dataRef = useRef<any>(null)
  const candleTimesRef = useRef<number[]>([])
  const [chartReady, setChartReady] = useState(false)
  const defaultContextDays = useAppStore(s => s.defaultContextDays)
  
  const [freq, setFreq] = useState<StudyFreq>('1min')
  const [forceRefresh, setForceRefresh] = useState(false)
  const [ctxDays, setCtxDays] = useState(study.context_days ?? defaultContextDays)
  const [showSMA20, setShowSMA20] = useState(false)
  const [showSMA50, setShowSMA50] = useState(false)
  const [showSMA100, setShowSMA100] = useState(false)
  const [showVWAP, setShowVWAP] = useState(false)
  const [showGaps, setShowGaps] = useState(false)
  const showGapsRef  = useRef(false)
  const gapZonesRef  = useRef<GapZone[]>([])
  const gapElsRef    = useRef<Map<string, SVGElement[]>>(new Map())
  const gapSvgRef    = useRef<SVGSVGElement | null>(null)
  const gapRafRef    = useRef<number>(0)
  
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

  const [localAnnotations, setLocalAnnotations] = useState<AnnotationItem[]>([])
  const localAnnotationsRef = useRef<AnnotationItem[]>([])
  useEffect(() => { localAnnotationsRef.current = localAnnotations }, [localAnnotations])

  const [contextMenu, setContextMenu] = useState<{ lineId: string; x: number; y: number; kind: 'line' | 'trade' } | null>(null)
  const [movingLineId, setMovingLineId] = useState<string | null>(null)

  // Initialize and sync local annotations when study ID changes
  useEffect(() => {
    const validNotes = (study.annotations || []).filter((n: any) => n.type === 'target_line' || n.type === 'trade' || typeof n.anchorRatioX === 'number')
    setLocalAnnotations(validNotes)
    onAnnotationsChange?.(validNotes)
  }, [study.id, study.annotations])

  const { data, isLoading, error, isFetching } = useQuery({
    queryKey: ['study-candles', study.id, freq, forceRefresh, ctxDays],
    queryFn: () => getStudyCandles(study.id, freq, forceRefresh, ctxDays),
    staleTime: Infinity,
  })

  const gapCandlesQuery = useQuery({
    queryKey: ['gap-candles', study.symbol],
    queryFn: () => getResearchCandles(
      study.symbol,
      'daily',
      format(subDays(new Date(), 365 * 3), 'yyyy-MM-dd'),
      format(new Date(), 'yyyy-MM-dd'),
    ),
    enabled: showGaps,
    staleTime: 60_000,
  })

  useEffect(() => { showGapsRef.current = showGaps }, [showGaps])

  useEffect(() => {
    if (!gapCandlesQuery.data?.candles?.length) { gapZonesRef.current = []; return }
    gapZonesRef.current = computeGapZones(gapCandlesQuery.data.candles)
  }, [gapCandlesQuery.data])

  // Gap overlay: create/destroy SVG + RAF when showGaps or chartReady changes
  useEffect(() => {
    const container = chartContainerRef.current
    cancelAnimationFrame(gapRafRef.current)
    gapElsRef.current.forEach(els => els.forEach(e => e.remove()))
    gapElsRef.current.clear()
    gapSvgRef.current?.remove()
    gapSvgRef.current = null

    if (!showGaps || !chartReady || !container) return

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:3'
    svg.setAttribute('width', '100%')
    svg.setAttribute('height', '650')
    container.style.position = 'relative'
    container.appendChild(svg)
    gapSvgRef.current = svg

    function rafLoop() {
      gapRafRef.current = requestAnimationFrame(rafLoop)
      const c = chartRef.current
      const s = gapSvgRef.current
      if (!c || !s || !candleSeriesRef.current || !container) return
      drawGapZones(
        gapZonesRef.current,
        c.timeScale(), candleSeriesRef.current,
        s, gapElsRef.current,
        true, container.clientWidth, 650, 650 * 0.82,
      )
    }
    rafLoop()

    return () => {
      cancelAnimationFrame(gapRafRef.current)
      gapElsRef.current.forEach(els => els.forEach(e => e.remove()))
      gapElsRef.current.clear()
      gapSvgRef.current?.remove()
      gapSvgRef.current = null
    }
  }, [showGaps, chartReady]) // eslint-disable-line react-hooks/exhaustive-deps

  // Theme Sync
  useEffect(() => {
    if (!chartRef.current) return
    const isSystemDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    const isDark = theme === 'dark' || (theme === 'system' && isSystemDark)
    chartRef.current.applyOptions({
      layout: { textColor: isDark ? '#9e9e99' : '#6b6b67' },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      }
    })
  }, [theme])

  const markerMutation = useMutation({
    mutationFn: (notesPayload: any[]) => updateStudy(study.id, { annotations: notesPayload }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['studies'] })
  })

  // Synchronous local update + background sync
  const updateLocalAndSave = (newList: AnnotationItem[]) => {
    setLocalAnnotations(newList)
    onAnnotationsChange?.(newList)
    markerMutation.mutate(newList)
  }
  useEffect(() => {
    if (!chartRef.current) return
    const isSystemDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    const isDark = theme === 'dark' || (theme === 'system' && isSystemDark)
    chartRef.current.applyOptions({
      layout: { textColor: isDark ? '#9e9e99' : '#6b6b67' },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      }
    })
  }, [theme])

  // Chart Mount
  useEffect(() => {
    if (!chartContainerRef.current) return
    const isSystemDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    const isDark = theme === 'dark' || (theme === 'system' && isSystemDark)
    
    const chart = createChart(chartContainerRef.current, {
      width: chartContainerRef.current.clientWidth, height: 650,
      crosshair: { mode: CrosshairMode.Normal },
      layout: { background: { color: 'transparent' }, textColor: isDark ? '#9e9e99' : '#6b6b67', attributionLogo: false },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      },
      timeScale: { timeVisible: true, secondsVisible: false },
    })
    
    chartRef.current = chart
    setChartReady(true)

    const onResize = () => { if (chartContainerRef.current) chart.applyOptions({ width: chartContainerRef.current.clientWidth }) }
    window.addEventListener('resize', onResize)
    
    return () => { 
      window.removeEventListener('resize', onResize)
      chart.remove()
      chartRef.current = null
      candleSeriesRef.current = null
      volumeSeriesRef.current = null
      indicatorSeriesRef.current = []
      setChartReady(false)
    }
  }, [study.id])

  // Right-click detection on price lines & trade arrows
  useEffect(() => {
    const el = chartContainerRef.current
    if (!el || !chartReady) return
    const handler = (e: MouseEvent) => {
      if (!candleSeriesRef.current || !chartRef.current) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const py = e.clientY - rect.top
      const px = e.clientX - rect.left
      const TOLERANCE = 6

      // Check trade arrows first (they're smaller targets)
      const ts = chartRef.current.timeScale()
      for (const trade of localAnnotationsRef.current.filter(n => n.type === 'trade')) {
        if (trade.anchorPrice === undefined || trade.anchorTime === undefined) continue
        const tradeY = candleSeriesRef.current.priceToCoordinate(trade.anchorPrice)
        const tradeX = ts.timeToCoordinate(trade.anchorTime as Time)
        if (tradeY !== null && tradeX !== null && Math.abs(tradeY - py) <= 14 && Math.abs((tradeX as number) - px) <= 14) {
          setContextMenu({ lineId: trade.id, x: px, y: py, kind: 'trade' })
          return
        }
      }

      // Check price lines
      for (const line of localAnnotationsRef.current.filter(n => n.type === 'target_line')) {
        if (line.targetPrice === undefined) continue
        const lineY = candleSeriesRef.current.priceToCoordinate(line.targetPrice)
        if (lineY !== null && Math.abs(lineY - py) <= TOLERANCE) {
          setContextMenu({ lineId: line.id, x: px, y: py, kind: 'line' })
          return
        }
      }
      setContextMenu(null)
    }
    el.addEventListener('contextmenu', handler)
    return () => el.removeEventListener('contextmenu', handler)
  }, [chartReady])

  // Data Sync
  useEffect(() => {
    if (!chartRef.current || !data?.candles?.length) return
    const chart = chartRef.current

    if (!candleSeriesRef.current) {
      candleSeriesRef.current = chart.addCandlestickSeries({ upColor: '#1D9E75', downColor: '#D85A30', borderUpColor: '#1D9E75', borderDownColor: '#D85A30', wickUpColor: '#1D9E75', wickDownColor: '#D85A30' })
    }

    if (!volumeSeriesRef.current) {
      const vs = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume' })
      chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })
      volumeSeriesRef.current = vs
    }

    const formattedCandles = data.candles.map((c: any) => ({
      time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close, timestamp: c.timestamp, volume: c.volume
    }))

    candleTimesRef.current = formattedCandles.map(c => c.time as number)
    candleSeriesRef.current.setData(formattedCandles)
    
    volumeSeriesRef.current.setData(data.candles.map((c: any) => ({ 
      time: toTime(c.timestamp), value: c.volume, color: c.close >= c.open ? 'rgba(29,158,117,0.4)' : 'rgba(216,90,48,0.4)' 
    })))
    
    chart.timeScale().fitContent()

  }, [data])

  // Indicators Sync
  useEffect(() => {
    if (!chartRef.current || !data?.candles?.length) return
    const chart = chartRef.current
    indicatorSeriesRef.current.forEach(s => { try { chart.removeSeries(s) } catch {} })
    indicatorSeriesRef.current = []

    const formattedCandles = data.candles.map((c: any) => ({
      timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume
    }))

    if (showSMA20) {
      const s = chart.addLineSeries({ color: 'rgb(41, 98, 255)', lineWidth: 2, crosshairMarkerVisible: false, priceLineVisible: false, lastValueVisible: false })
      s.setData(calcSMA(formattedCandles, 20))
      indicatorSeriesRef.current.push(s)
    }
    if (showSMA50) {
      const s = chart.addLineSeries({ color: 'rgb(255, 109, 0)', lineWidth: 2, crosshairMarkerVisible: false, priceLineVisible: false, lastValueVisible: false })
      s.setData(calcSMA(formattedCandles, 50))
      indicatorSeriesRef.current.push(s)
    }
    if (showSMA100) {
      const s = chart.addLineSeries({ color: 'rgb(76, 175, 80)', lineWidth: 2, crosshairMarkerVisible: false, priceLineVisible: false, lastValueVisible: false })
      s.setData(calcSMA(formattedCandles, 100))
      indicatorSeriesRef.current.push(s)
    }
    if (showVWAP) {
      const s = chart.addLineSeries({ color: 'rgb(156, 39, 176)', lineWidth: 2, crosshairMarkerVisible: false, priceLineVisible: false, lastValueVisible: false })
      s.setData(calcVWAP(formattedCandles))
      indicatorSeriesRef.current.push(s)
    }
  }, [showSMA20, showSMA50, showSMA100, showVWAP, data])

  // Target Line Native Sync
  const priceLinesRef = useRef<{ id: string, line: IPriceLine }[]>([])
  
  useEffect(() => {
    if (!candleSeriesRef.current) return
    const series = candleSeriesRef.current
    const targetLines = localAnnotations.filter(n => n.type === 'target_line')

    priceLinesRef.current.forEach(item => {
      if (!targetLines.find(n => n.id === item.id)) {
        try { series.removePriceLine(item.line) } catch (e) {}
      }
    })

    const currentLines: {id: string, line: IPriceLine}[] = []
    targetLines.forEach(item => {
      let existing = priceLinesRef.current.find(r => r.id === item.id)
      if (!existing && item.targetPrice !== undefined) {
        existing = {
          id: item.id,
          line: series.createPriceLine({
            price: item.targetPrice,
            color: item.color ?? '#D85A30',
            lineWidth: item.lineWidth ?? 1,
            lineStyle: 1,
            axisLabelVisible: true,
            title: ''
          })
        }
      }
      if (existing) {
        existing.line.applyOptions({ color: item.color ?? '#D85A30', lineWidth: item.lineWidth ?? 1 })
        currentLines.push(existing)
      }
    })
    
    priceLinesRef.current = currentLines
  }, [localAnnotations, data])

  // ── Trade arrows + ledger ────────────────────────────────────────────────
  const [tradeArrows, setTradeArrows] = useState<{ id: string; x: number; y: number; side: 'buy' | 'sell'; qty: number; price: number }[]>([])
  // Track previous positions to avoid spurious React re-renders on every RAF tick
  const prevArrowsRef = useRef<typeof tradeArrows>([])
  const [showLedger, setShowLedger] = useState(false)

  const recalcArrows = useCallback(() => {
    if (!chartRef.current || !candleSeriesRef.current) {
      if (prevArrowsRef.current.length > 0) { prevArrowsRef.current = []; setTradeArrows([]) }
      return
    }
    const ts = chartRef.current.timeScale()
    const ps = candleSeriesRef.current
    const times = candleTimesRef.current
    const arr = localAnnotationsRef.current.filter(n => n.type === 'trade').map(t => {
      let renderTime = t.anchorTime as number
      let x = ts.timeToCoordinate(renderTime as Time)
      // Snap to nearest candle when the exact timestamp falls in a data gap
      if (x === null && times.length > 0) {
        let nearest = times[0], minDist = Math.abs(times[0] - renderTime)
        for (const ct of times) {
          const d = Math.abs(ct - renderTime)
          if (d < minDist) { minDist = d; nearest = ct }
        }
        x = ts.timeToCoordinate(nearest as Time)
      }
      const y = ps.priceToCoordinate(t.anchorPrice ?? 0)
      if (x === null || y === null) return null
      return { id: t.id, x: x as number, y: y as number, side: t.side!, qty: t.quantity!, price: t.anchorPrice! }
    }).filter(Boolean) as typeof tradeArrows
    // Only trigger a React re-render when positions actually shift by ≥0.5px
    const prev = prevArrowsRef.current
    const changed = arr.length !== prev.length || arr.some((a, i) =>
      a.id !== prev[i]?.id || Math.abs(a.x - prev[i].x) >= 0.5 || Math.abs(a.y - prev[i].y) >= 0.5
    )
    if (changed) { prevArrowsRef.current = arr; setTradeArrows(arr) }
  }, [])

  // Continuous RAF loop — same pattern as ChartComment, catches every zoom/pan/price-scale drag
  useEffect(() => {
    if (!chartReady) return
    let rafId: number
    const loop = () => { recalcArrows(); rafId = requestAnimationFrame(loop) }
    rafId = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(rafId)
  }, [chartReady, recalcArrows])

  // ── Crosshair hover → trade tooltip ────────────────────────────────────
  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current) return
    const chart = chartRef.current
    const series = candleSeriesRef.current
    const handler = (param: MouseEventParams) => {
      if (!param.point) { setTradeTooltip(null); return }
      const trades = localAnnotationsRef.current.filter(n => n.type === 'trade')
      const ts = chart.timeScale()
      for (const t of trades) {
        if (t.anchorPrice === undefined || t.anchorTime === undefined) continue
        const y = series.priceToCoordinate(t.anchorPrice)
        const x = ts.timeToCoordinate(t.anchorTime as Time)
        if (y !== null && x !== null && Math.abs((param.point.y ?? 0) - y) <= 16 && Math.abs((param.point.x ?? 0) - (x as number)) <= 16) {
          setTradeTooltip({
            x: (x as number) + 16,
            y: y - 40,
            side: t.side ?? 'buy',
            qty: t.quantity ?? 0,
            price: t.anchorPrice,
          })
          return
        }
      }
      setTradeTooltip(null)
    }
    chart.subscribeCrosshairMove(handler)
    return () => chart.unsubscribeCrosshairMove(handler)
  }, [chartReady, data])

  const loadChart = (f: StudyFreq, refresh = false) => {
    setFreq(f); setForceRefresh(refresh)
  }

  const toggleNoteMode = (e: React.MouseEvent) => {
    e.stopPropagation()
    const next = !isAddingNote
    clearAllModes()
    if (next) { setIsAddingNote(true); isAddingNoteRef.current = true }
  }

  const toggleLineMode = (e: React.MouseEvent) => {
    e.stopPropagation()
    const next = !isAddingLine
    clearAllModes()
    if (next) { setIsAddingLine(true); isAddingLineRef.current = true }
  }

  const toggleMeasureMode = (e: React.MouseEvent) => {
    e.stopPropagation()
    const next = !isMeasuring
    setIsMeasuring(next)
    isMeasuringRef.current = next
    setIsAddingNote(false)
    isAddingNoteRef.current = false
    setIsAddingLine(false)
    isAddingLineRef.current = false
    setIsAddingTrade(null)
    isAddingTradeRef.current = null
    if (!next) {
      setMeasureStart(null)
      setMeasureEnd(null)
      measureStartRef.current = null
    }
  }

  const clearAllModes = () => {
    setIsAddingNote(false); isAddingNoteRef.current = false
    setIsAddingLine(false); isAddingLineRef.current = false
    setIsMeasuring(false); isMeasuringRef.current = false
    setIsAddingTrade(null); isAddingTradeRef.current = null
    setMeasureStart(null); setMeasureEnd(null); measureStartRef.current = null
  }

  const toggleTradeMode = (side: 'buy' | 'sell') => {
    const isActive = isAddingTrade === side
    clearAllModes()
    if (!isActive) {
      setIsAddingTrade(side)
      isAddingTradeRef.current = side
    }
  }

  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isAddingNoteRef.current && !isAddingLineRef.current && !isMeasuringRef.current && !isAddingTradeRef.current && !movingLineId) return
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top

    // Confirm move — place line at clicked price
    if (movingLineId) {
      const newPrice = candleSeriesRef.current?.coordinateToPrice(py)
      if (newPrice !== null && newPrice !== undefined) {
        updateLocalAndSave(localAnnotations.map(n => n.id === movingLineId ? { ...n, targetPrice: newPrice } : n))
      }
      setMovingLineId(null)
      return
    }

    let anchorTime
    let anchorPrice
    if (chartRef.current && candleSeriesRef.current) {
        anchorTime = chartRef.current.timeScale().coordinateToTime(px as any) || undefined
        anchorPrice = candleSeriesRef.current.coordinateToPrice(py) || undefined
    }

    if (isAddingTradeRef.current) {
      if (anchorPrice !== undefined && anchorTime !== undefined) {
        setTradeForm({ side: isAddingTradeRef.current, price: anchorPrice, time: anchorTime })
        setTradePrice(anchorPrice.toFixed(2))
      }
      setIsAddingTrade(null)
      isAddingTradeRef.current = null
      return
    }

    if (isMeasuringRef.current) {
        if (anchorPrice !== undefined && anchorTime !== undefined) {
           const point = { time: anchorTime, price: anchorPrice }
           setMeasureStart(point)
           measureStartRef.current = point
           setMeasureEnd(point)
        }
        return
    }

    if (isAddingLineRef.current) {
       if (anchorPrice !== undefined) {
         const newAnnotation: AnnotationItem = {
           id: Math.random().toString(36).substring(2, 9),
           type: 'target_line',
           targetPrice: anchorPrice,
         }
         updateLocalAndSave([...localAnnotations, newAnnotation])
       }
       setIsAddingLine(false)
       isAddingLineRef.current = false
       return
    }

    const newAnnotation: AnnotationItem = {
      id: Math.random().toString(36).substring(2, 9),
      type: 'note',
      anchorRatioX: px / rect.width,
      anchorRatioY: py / rect.height,
      anchorTime,
      anchorPrice,
      bubbleOffsetX: 20,
      bubbleOffsetY: -80,
      text: '',
    }
    updateLocalAndSave([...localAnnotations, newAnnotation])
    setIsAddingNote(false)
    isAddingNoteRef.current = false
  }

  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top

    // Live preview while dragging a line
    if (movingLineId && candleSeriesRef.current) {
      const newPrice = candleSeriesRef.current.coordinateToPrice(py)
      if (newPrice !== null) {
        priceLinesRef.current.find(r => r.id === movingLineId)?.line.applyOptions({ price: newPrice })
      }
      return
    }

    if (isMeasuringRef.current && measureStartRef.current && chartRef.current && candleSeriesRef.current) {
      const anchorTime = chartRef.current.timeScale().coordinateToTime(px as any)
      const anchorPrice = candleSeriesRef.current.coordinateToPrice(py)
      if (anchorTime !== null && anchorPrice !== null) {
        setMeasureEnd({ time: anchorTime, price: anchorPrice })
      }
    }
  }

  const handleOverlayPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isMeasuringRef.current && measureStartRef.current) {
       measureStartRef.current = null // Stop drag state, keep renders
    }
  }

  return (
    <div className={styles.field}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <label className={styles.label} style={{ margin: 0 }}>Chart</label>
        <div style={{ display: 'flex', gap: 4 }}>
          {STUDY_FREQS.map(f => (
            <button key={f} className={`${styles.chip} ${freq === f && data ? styles.chipActive : ''}`}
              onClick={() => loadChart(f)}>{f}</button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
          T-
          <input
             type="number"
             min={0} max={60}
             value={ctxDays}
             onChange={e => setCtxDays(Number(e.target.value))}
             onBlur={() => {
               updateStudy(study.id, { context_days: ctxDays }).then(() => {
                 qc.invalidateQueries({queryKey: ['studies']})
               })
             }}
             title="Override default context for this specific chart"
             style={{ width: 44, padding: '2px 4px', background: 'var(--bg-tertiary)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text-primary)', outline: 'none' }}
          />
          days
        </div>
        <button className={styles.chip} title="Refresh data" onClick={() => loadChart(freq, true)} disabled={isFetching}>
          {isFetching ? '…' : '↻ Refresh'}
        </button>
        {data?.source && (
          <span style={{ fontSize: 11, color: data.source === 'cache' ? '#1D9E75' : '#BA7517', background: data.source === 'cache' ? '#E1F5EE' : '#FAEEDA', borderRadius: 4, padding: '2px 6px', fontWeight: 500 }}>
            {data.source === 'cache' ? '✓ Cached' : '⚡ Live'}
          </span>
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <button className={`${styles.chip} ${showVWAP ? styles.chipActive : ''}`} onClick={() => setShowVWAP(!showVWAP)}>VWAP</button>
        <button className={`${styles.chip} ${showSMA20 ? styles.chipActive : ''}`} onClick={() => setShowSMA20(!showSMA20)}>SMA 20</button>
        <button className={`${styles.chip} ${showSMA50 ? styles.chipActive : ''}`} onClick={() => setShowSMA50(!showSMA50)}>SMA 50</button>
        <button className={`${styles.chip} ${showSMA100 ? styles.chipActive : ''}`} onClick={() => setShowSMA100(!showSMA100)}>SMA 100</button>
        <button
          className={styles.chip}
          onClick={() => setShowGaps(v => !v)}
          style={showGaps ? {
            background: 'var(--text-primary)', color: 'var(--bg-primary)',
            fontWeight: 600, borderColor: 'var(--text-primary)',
          } : {}}
        >
          Gaps
        </button>
        <div style={{ width: 1, background: 'var(--border)', margin: '0 4px' }} />
        <button 
          className={`${styles.chip} ${isMeasuring ? styles.chipActive : ''}`} 
          style={{ cursor: 'pointer' }}
          onClick={toggleMeasureMode}
        >
          {isMeasuring ? 'Exit Measure' : '📏 Measure'}
        </button>
        <button 
          className={`${styles.chip} ${isAddingNote ? styles.chipActive : ''}`} 
          style={{ cursor: 'pointer' }}
          onClick={toggleNoteMode}
        >
          {isAddingNote ? 'Cancel Note' : '+ Note'}
        </button>
        <button
          className={`${styles.chip} ${isAddingLine ? styles.chipActive : ''}`}
          style={{ cursor: 'pointer' }}
          onClick={toggleLineMode}
        >
          {isAddingLine ? 'Cancel Level' : '+ Level'}
        </button>
        <div style={{ width: 1, background: 'var(--border)', margin: '0 4px' }} />
        <button
          className={`${styles.chip} ${isAddingTrade === 'buy' ? styles.chipActive : ''}`}
          style={{ cursor: 'pointer', color: isAddingTrade === 'buy' ? '#1D9E75' : undefined, borderColor: isAddingTrade === 'buy' ? '#1D9E75' : undefined }}
          onClick={() => toggleTradeMode('buy')}
        >
          {isAddingTrade === 'buy' ? 'Click chart...' : '▲ Buy'}
        </button>
        <button
          className={`${styles.chip} ${isAddingTrade === 'sell' ? styles.chipActive : ''}`}
          style={{ cursor: 'pointer', color: isAddingTrade === 'sell' ? '#D85A30' : undefined, borderColor: isAddingTrade === 'sell' ? '#D85A30' : undefined }}
          onClick={() => toggleTradeMode('sell')}
        >
          {isAddingTrade === 'sell' ? 'Click chart...' : '▼ Sell'}
        </button>
        <button
          className={`${styles.chip} ${showLedger ? styles.chipActive : ''}`}
          style={{ cursor: 'pointer' }}
          onClick={() => setShowLedger(v => !v)}
          title="Toggle trade ledger"
        >
          📋 Trades
        </button>
        {localAnnotations.filter(n => n.type === 'target_line').map(line => (
           <div key={line.id} style={{ display: 'flex', alignItems: 'center', background: 'var(--surface-2)', padding: '2px 8px', borderRadius: 4, fontSize: 13, border: '1px solid var(--border)' }}>
              <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: line.color ?? '#D85A30', marginRight: 5, flexShrink: 0 }} />
              ${line.targetPrice?.toFixed(2)}
              {line.showInReplay && <span title="Shown in replay" style={{ marginLeft: 4, fontSize: 10, color: 'var(--text-tertiary)' }}>▶</span>}
              <button
                onClick={(e) => { e.stopPropagation(); updateLocalAndSave(localAnnotations.filter(n => n.id !== line.id)) }}
                style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', marginLeft: 8, padding: 0 }}
                title="Delete level"
              >✕</button>
           </div>
        ))}
      </div>

      {/* Trade ledger */}
      {showLedger && (() => {
        // Derive the study's ET trading date ("YYYY-MM-DD") so TradeLedger can use it
        // as the date component when building anchorTime for new trades. Without this,
        // trades added after 8 PM ET get stamped to the next UTC day and fall off-chart.
        const studyDate = new Date(study.study_date)
        const etFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
        const etP = Object.fromEntries(etFmt.formatToParts(studyDate).map(p => [p.type, p.value]))
        const studyTradingDate = `${etP.year}-${etP.month}-${etP.day}`
        return (
          <TradeLedger
            annotations={localAnnotations}
            tradeMode={tradeMode}
            tradingDate={studyTradingDate}
            onUpdate={(id, updates) => updateLocalAndSave(localAnnotations.map(n => n.id === id ? { ...n, ...updates } : n))}
            onDelete={id => updateLocalAndSave(localAnnotations.filter(n => n.id !== id))}
            onAdd={trade => updateLocalAndSave([...localAnnotations, { ...trade, id: Math.random().toString(36).substring(2, 9) }])}
          />
        )
      })()}

      {/* Trade entry form popover */}
      {tradeForm && (() => {
        const accent = tradeForm.side === 'buy' ? '#1D9E75' : '#D85A30'
        const confirmTrade = () => {
          const qty = parseInt(tradeQty)
          const price = parseFloat(tradePrice)
          if (qty > 0 && price > 0) {
            const newTrade: AnnotationItem = {
              id: Math.random().toString(36).substring(2, 9),
              type: 'trade',
              side: tradeForm.side,
              anchorTime: tradeForm.time,
              anchorPrice: price,
              quantity: qty,
            }
            updateLocalAndSave([...localAnnotations, newTrade])
            setTradeForm(null)
          }
        }
        const onKey = (e: React.KeyboardEvent) => {
          if (e.key === 'Enter') confirmTrade()
          if (e.key === 'Escape') setTradeForm(null)
        }
        return (
          <>
            <div style={{ position: 'fixed', inset: 0, zIndex: 99 }} onClick={() => setTradeForm(null)} />
            <div style={{
              display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8,
              padding: '8px 12px', borderRadius: 6,
              background: tradeForm.side === 'buy' ? 'rgba(29,158,117,0.08)' : 'rgba(216,90,48,0.08)',
              border: `1px solid ${accent}`,
              position: 'relative', zIndex: 100,
            }}>
              <span style={{ fontWeight: 600, color: accent, fontSize: 13, whiteSpace: 'nowrap' }}>
                {tradeForm.side === 'buy' ? '▲ Buy' : '▼ Sell'}
              </span>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}>
                Qty
                <input type="number" value={tradeQty} onChange={e => setTradeQty(e.target.value)} onKeyDown={onKey} autoFocus min={1}
                  style={{ width: 70, padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: 12, fontFamily: 'var(--font-mono)' }}
                />
              </label>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}>
                Price
                <input type="number" step="0.01" value={tradePrice} onChange={e => setTradePrice(e.target.value)} onKeyDown={onKey}
                  style={{ width: 80, padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: 12, fontFamily: 'var(--font-mono)' }}
                />
              </label>
              <button className={styles.chip} style={{ color: accent, borderColor: accent }} onClick={confirmTrade}>Confirm</button>
              <button className={styles.chip} onClick={() => setTradeForm(null)}>Cancel</button>
            </div>
          </>
        )
      })()}

      {isLoading && <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 6 }}>Fetching data…</div>}
      {error && <div style={{ fontSize: 13, color: '#D85A30', marginBottom: 6 }}>{(error as any)?.response?.data?.detail ?? (error as Error).message}</div>}
      {!data && !isLoading && !error && (
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 6 }}>Could not load chart data.</div>
      )}
      
      <div style={{ position: 'relative' }}>
        <div 
          ref={chartContainerRef} 
          style={{ 
            borderRadius: 8, overflow: 'hidden', 
            cursor: (isAddingNote || isAddingLine || isMeasuring || isAddingTrade) ? 'crosshair' : 'default',
            userSelect: 'none'
          }} 
        />
      <div
        ref={el => { if (el && !overlayEl) setOverlayEl(el) }}
        style={{
          position: 'absolute',
          inset: 0,
          cursor: movingLineId ? 'ns-resize' : (isAddingNote || isAddingLine || isMeasuring || isAddingTrade) ? 'crosshair' : 'default',
          zIndex: 5,
          pointerEvents: (isAddingNote || isAddingLine || isMeasuring || isAddingTrade || !!movingLineId) ? 'all' : 'none',
        }}
        onPointerDown={handleOverlayPointerDown}
        onPointerMove={handleOverlayPointerMove}
        onPointerUp={handleOverlayPointerUp}
      />
      {/* Active Measurement UI */}
      {isMeasuring && measureStart && measureEnd && overlayEl && (
         <ChartMeasureTool
           startPoint={measureStart}
           endPoint={measureEnd}
           chart={chartRef.current}
           series={candleSeriesRef.current}
           containerEl={overlayEl}
         />
      )}
      {overlayEl && localAnnotations.filter(n => n.type !== 'target_line' && n.type !== 'trade').map(note => (
        <ChartComment
          key={note.id}
          note={note}
          chart={chartRef.current}
          series={candleSeriesRef.current}
          containerEl={overlayEl}
          isAddingNote={isAddingNote}
          onUpdate={(id, updates) => {
            updateLocalAndSave(localAnnotations.map(n => n.id === id ? { ...n, ...updates } : n))
          }}
          onDelete={id => {
            updateLocalAndSave(localAnnotations.filter(n => n.id !== id))
          }}
        />
      ))}

      {/* Trade arrows — tip aligned exactly to price coordinate */}
      {tradeArrows.map(a => (
        <div key={a.id} style={{
          position: 'absolute',
          left: a.x,
          top: a.y,
          // BUY ▲: tip is SVG y=0 (top) → don't shift vertically, top of div = price
          // SELL ▼: tip is SVG y=12 (bottom) → shift up 100% so bottom of div = price
          transform: a.side === 'buy' ? 'translateX(-50%)' : 'translate(-50%, -100%)',
          pointerEvents: 'none',
          zIndex: 10,
        }}>
          <svg width="14" height="12" viewBox="0 0 14 12"
            style={{ display: 'block', overflow: 'visible', filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.5))' }}>
            {a.side === 'buy' ? (
              <polygon points="7,0 14,12 0,12" fill="#1D9E75"
                stroke="rgba(0,0,0,0.7)" strokeWidth="1.5" strokeLinejoin="round" />
            ) : (
              <polygon points="7,12 14,0 0,0" fill="#D85A30"
                stroke="rgba(0,0,0,0.7)" strokeWidth="1.5" strokeLinejoin="round" />
            )}
          </svg>
        </div>
      ))}

      {/* Trade hover tooltip */}
      {tradeTooltip && (
        <div style={{
          position: 'absolute',
          left: tradeTooltip.x,
          top: Math.max(0, tradeTooltip.y),
          zIndex: 20,
          pointerEvents: 'none',
          background: tradeTooltip.side === 'buy' ? '#1D9E75' : '#D85A30',
          color: '#fff',
          padding: '4px 8px',
          borderRadius: 4,
          fontSize: 11,
          fontWeight: 600,
          fontFamily: 'var(--font-mono)',
          whiteSpace: 'nowrap',
          boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
        }}>
          {tradeTooltip.side === 'buy' ? 'BUY' : 'SELL'} {tradeTooltip.qty} @ ${tradeTooltip.price.toFixed(2)}
        </div>
      )}

      {/* Right-click context menu (price lines & trades) */}
      {contextMenu && (() => {
        const item = localAnnotations.find(n => n.id === contextMenu.lineId)
        if (!item) return null

        const menuBtnStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '7px 12px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }
        const hoverIn = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = 'var(--bg-secondary)' }
        const hoverOut = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = 'none' }

        // ── Trade context menu ──
        if (contextMenu.kind === 'trade') {
          const accent = item.side === 'buy' ? '#1D9E75' : '#D85A30'
          return (
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 99 }}
                onClick={() => setContextMenu(null)}
                onContextMenu={e => { e.preventDefault(); setContextMenu(null) }}
              />
              <div style={{
                position: 'absolute', left: contextMenu.x, top: contextMenu.y,
                zIndex: 100, background: 'var(--bg-primary)', border: '0.5px solid var(--border)',
                borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.2)', minWidth: 160,
                padding: '4px 0', fontSize: 13,
              }}>
                <div style={{ padding: '7px 12px', color: accent, fontWeight: 600, fontSize: 12, fontFamily: 'var(--font-mono)' }}>
                  {item.side === 'buy' ? '▲ BUY' : '▼ SELL'} {item.quantity} @ ${item.anchorPrice?.toFixed(2)}
                </div>
                <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />
                <button
                  style={{ ...menuBtnStyle, color: '#D85A30' }}
                  onMouseEnter={hoverIn} onMouseLeave={hoverOut}
                  onClick={() => { updateLocalAndSave(localAnnotations.filter(n => n.id !== item.id)); setContextMenu(null) }}
                >Delete trade</button>
              </div>
            </>
          )
        }

        // ── Price line context menu ──
        const lineColor = item.color ?? '#D85A30'
        return (
          <>
            <div style={{ position: 'fixed', inset: 0, zIndex: 99 }}
              onClick={() => setContextMenu(null)}
              onContextMenu={e => { e.preventDefault(); setContextMenu(null) }}
            />
            <div style={{
              position: 'absolute', left: contextMenu.x, top: contextMenu.y,
              zIndex: 100, background: 'var(--bg-primary)', border: '0.5px solid var(--border)',
              borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.2)', minWidth: 176,
              padding: '4px 0', fontSize: 13,
            }}>
              <button style={{ ...menuBtnStyle, color: 'var(--text-primary)' }} onMouseEnter={hoverIn} onMouseLeave={hoverOut}
                onClick={() => { setMovingLineId(item.id); setContextMenu(null) }}
              >↕ Move line</button>

              <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />

              <div style={{ padding: '6px 12px' }}>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Color</div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {LINE_COLORS.map(c => (
                    <button key={c} title={c}
                      style={{
                        width: 20, height: 20, borderRadius: '50%', background: c, cursor: 'pointer',
                        border: lineColor === c ? '2px solid var(--text-primary)' : '2px solid transparent',
                        outline: 'none', flexShrink: 0,
                      }}
                      onClick={() => updateLocalAndSave(localAnnotations.map(n => n.id === item.id ? { ...n, color: c } : n))}
                    />
                  ))}
                </div>
              </div>

              <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />

              <div style={{ padding: '6px 12px' }}>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Thickness</div>
                <div style={{ display: 'flex', gap: 5 }}>
                  {([1, 2, 3, 4] as const).map(w => (
                    <button key={w} title={`${w}px`}
                      style={{
                        width: 32, height: 24, borderRadius: 4, cursor: 'pointer',
                        background: (item.lineWidth ?? 1) === w ? 'var(--bg-secondary)' : 'none',
                        border: (item.lineWidth ?? 1) === w ? '1px solid var(--border-md)' : '1px solid var(--border)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}
                      onClick={() => updateLocalAndSave(localAnnotations.map(n => n.id === item.id ? { ...n, lineWidth: w } : n))}
                    >
                      <div style={{ width: 18, height: w, background: lineColor, borderRadius: 1 }} />
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', cursor: 'pointer', userSelect: 'none' }}>
                <input type="checkbox" checked={!!item.showInReplay}
                  onChange={e => updateLocalAndSave(localAnnotations.map(n => n.id === item.id ? { ...n, showInReplay: e.target.checked } : n))}
                />
                Show in replay
              </label>

              <div style={{ height: '0.5px', background: 'var(--border)', margin: '3px 0' }} />

              <button
                style={{ ...menuBtnStyle, color: '#D85A30' }}
                onMouseEnter={hoverIn} onMouseLeave={hoverOut}
                onClick={() => { updateLocalAndSave(localAnnotations.filter(n => n.id !== item.id)); setContextMenu(null) }}
              >Delete</button>
            </div>
          </>
        )
      })()}
      </div>
    </div>
  )
}

function StudyEditor({ study, options, onClose }: { study: Study | null; options: Record<string, string[]>; onClose: () => void }) {
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [importMsg, setImportMsg] = useState<string | null>(null)
  const [currentAnnotations, setCurrentAnnotations] = useState<AnnotationItem[]>(study?.annotations ?? [])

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

  const isNew = !study
  const [form, setForm] = useState({
    symbol: study?.symbol ?? '',
    study_date: study ? toLocalDT(new Date(study.study_date)) : toLocalDT(new Date()),
    timeframe: study?.timeframe ?? '',
    setup_type: study?.setup_type ?? '',
    notes: study?.notes ?? '',
    what_to_watch: study?.what_to_watch ?? '',
    outcome: study?.outcome ?? '',
    rating: study?.rating ?? '',
  })
  const [screenshots, setScreenshots] = useState<string[]>(study?.screenshots ?? [])
  const [tradeMode, setTradeMode] = useState<'intraday' | 'multiday'>('intraday')

  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))

  const saveMutation = useMutation({
    mutationFn: async () => {
      // Explicitly omit 'annotations' — those are managed by the chart marker system
      const { ...formData } = form
      const payload = { ...formData, study_date: new Date(form.study_date).toISOString() }
      if (isNew) return createStudy(payload)
      return updateStudy(study!.id, payload)
    },
    onSuccess: () => { 
      qc.invalidateQueries({ queryKey: ['studies'] })
      if (!isNew && study) qc.invalidateQueries({ queryKey: ['study-candles', study.id] })
      onClose() 
    }
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteStudy(study!.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['studies'] }); onClose() }
  })

  const handleUpload = async (file: File) => {
    if (!study) return
    setUploading(true)
    try {
      const res = await uploadStudyScreenshot(study.id, file)
      setScreenshots(res.screenshots)
      qc.invalidateQueries({ queryKey: ['studies'] })
    } finally { setUploading(false) }
  }

  const handleDeleteScreenshot = async (path: string) => {
    if (!study) return
    const filename = path.split('/')[1]
    const res = await deleteStudyScreenshot(study.id, filename)
    setScreenshots(res.screenshots)
  }

  return (
    <div className={styles.editor}>
      <div className={styles.editorHeader}>
        <span className={styles.editorTitle}>{isNew ? 'New chart study' : `${study.symbol} — ${format(parseISO(study.study_date), 'MMM d, yyyy')}`}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          {!isNew && (
            <button className={styles.deleteBtn} onClick={() => { if (confirm('Delete this study?')) deleteMutation.mutate() }}>Delete</button>
          )}
          <button className={styles.closeBtn} onClick={onClose}>✕</button>
        </div>
      </div>

      <div className={styles.editorBody}>
        <div className={styles.editorLeft}>
          <div className={styles.row2}>
          <div className={styles.field}>
            <label className={styles.label}>Symbol</label>
            <input className={styles.input} value={form.symbol} onChange={e => set('symbol', e.target.value.toUpperCase())} placeholder="e.g. NVDA" />
          </div>
          <div className={styles.field}>
            <label className={styles.label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              Date / time
              <div style={{ display: 'flex', gap: 3 }}>
                {(['intraday', 'multiday'] as const).map(m => (
                  <button key={m} type="button"
                    className={styles.chip}
                    style={{
                      fontSize: 10, padding: '1px 7px',
                      background: tradeMode === m ? 'var(--text-primary)' : 'transparent',
                      color:      tradeMode === m ? 'var(--bg-primary)'   : 'var(--text-tertiary)',
                      borderColor: tradeMode === m ? 'var(--text-primary)' : undefined,
                      fontWeight: tradeMode === m ? 600 : 400,
                    }}
                    onClick={() => setTradeMode(m)}>
                    {m === 'intraday' ? 'Intraday' : 'Multi-day'}
                  </button>
                ))}
              </div>
            </label>
            <input className={styles.input} type="datetime-local" value={form.study_date} onChange={e => set('study_date', e.target.value)} />
          </div>
        </div>

        <div className={styles.row3}>
          <div className={styles.field}>
            <label className={styles.label}>Timeframe</label>
            <select className={styles.input} value={form.timeframe} onChange={e => set('timeframe', e.target.value)}>
              <option value="">—</option>
              {(options.timeframes ?? []).map((t: string) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className={styles.field}>
            <label className={styles.label}>Setup type</label>
            <SetupTypeSelector
              value={form.setup_type}
              onChange={v => set('setup_type', v)}
              options={options.setup_types ?? []}
              customTypes={options.custom_setup_types ?? []}
            />
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            Grade
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {importMsg && (
                <span style={{ fontSize: 11, fontWeight: 400, color: importMsg.startsWith('✓') ? '#1D9E75' : '#D85A30' }}>
                  {importMsg}
                </span>
              )}
              <input ref={importRef} type="file" accept=".csv,.xlsx,.xls" style={{ display: 'none' }} onChange={handleImport} />
              <button type="button" className={styles.chip} style={{ fontSize: 11, padding: '1px 8px' }}
                title="Import trades from CSV or Excel" onClick={() => importRef.current?.click()}>
                ↑ Import trades
              </button>
            </span>
          </label>
          <div className={styles.chipRow}>
            {['A', 'B', 'C'].map(r => (
              <button
                key={r}
                className={`${styles.chip} ${form.rating === r ? styles.chipActive : ''}`}
                style={form.rating === r ? { background: RATING_BG[r], color: RATING_COLOR[r], borderColor: RATING_COLOR[r] } : {}}
                onClick={() => set('rating', form.rating === r ? '' : r)}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label}>What you observed</label>
          <textarea className={styles.textarea} rows={3} placeholder="Describe the setup — price action, structure, why it caught your eye..." value={form.notes} onChange={e => set('notes', e.target.value)} />
        </div>

        <div className={styles.field}>
          <label className={styles.label}>What to watch for (confirmation)</label>
          <textarea className={styles.textarea} rows={2} placeholder="What would need to happen for this to be a trade?" value={form.what_to_watch} onChange={e => set('what_to_watch', e.target.value)} />
        </div>

        <div className={styles.field}>
          <label className={styles.label}>Outcome / follow-up</label>
          <textarea className={styles.textarea} rows={2} placeholder="What actually happened? Did the setup play out?" value={form.outcome} onChange={e => set('outcome', e.target.value)} />
        </div>

        <div className={styles.editorFooter}>
          <button className={styles.saveBtn} onClick={() => saveMutation.mutate()} disabled={!form.symbol || saveMutation.isPending}>
            {saveMutation.isPending ? 'Saving...' : isNew ? 'Create study' : 'Save changes'}
          </button>
        </div>
      </div>

        <div className={styles.editorRight}>
          {!isNew && (
            <div className={styles.field}>
              <label className={styles.label}>Screenshots</label>
              {screenshots.length > 0 && (
                <div className={styles.screenshotGrid}>
                  {screenshots.map(path => (
                    <div key={path} className={styles.screenshotThumb}>
                      <img src={studyScreenshotUrl(path)} alt="chart" onClick={() => setLightbox(studyScreenshotUrl(path))} />
                      <button className={styles.screenshotDelete} onClick={() => handleDeleteScreenshot(path)}>✕</button>
                    </div>
                  ))}
                </div>
              )}
              <div className={styles.uploadZone} onClick={() => fileRef.current?.click()}>
                <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUpload(e.target.files[0]) }} />
                <span>{uploading ? 'Uploading...' : '+ Drop chart screenshot here or click to upload'}</span>
              </div>
            </div>
          )}

          {!isNew && <StudyChart key={study!.id} study={study!} onAnnotationsChange={setCurrentAnnotations} tradeMode={tradeMode} />}
          {!isNew && <StudyReplayChart study={study!} replayLines={currentAnnotations.filter(a => a.showInReplay)} />}
          {isNew && <p className={styles.hint}>Save the study first, then the chart will be available.</p>}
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

export default function ChartStudyPage() {
  const [selected, setSelected] = useState<Study | null | 'new'>('new')
  const [filterSetup, setFilterSetup] = useState('')
  const [filterRating, setFilterRating] = useState('')
  const [filterSymbol, setFilterSymbol] = useState('')

  const { data: studies = [] } = useQuery({
    queryKey: ['studies', filterSetup, filterRating, filterSymbol],
    queryFn: () => getStudies({
      ...(filterSetup && { setup_type: filterSetup }),
      ...(filterRating && { rating: filterRating }),
      ...(filterSymbol && { symbol: filterSymbol }),
    })
  })

  const { data: options = {} } = useQuery({ queryKey: ['study-options'], queryFn: getStudyOptions })

  return (
    <div className={styles.page}>
      <div className={styles.sidebar}>
        <div className={styles.sidebarTop}>
          <div className={styles.sidebarTitle}>Chart studies</div>
          <button className={styles.newBtn} onClick={() => setSelected('new')}>+ New</button>
        </div>

        <div className={styles.filters}>
          <input className={styles.filterInput} placeholder="Symbol..." value={filterSymbol} onChange={e => setFilterSymbol(e.target.value.toUpperCase())} />
          <select className={styles.filterInput} value={filterSetup} onChange={e => setFilterSetup(e.target.value)}>
            <option value="">All setups</option>
            {(options.setup_types ?? []).map((s: string) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
          </select>
          <div className={styles.ratingFilter}>
            {['', 'A', 'B', 'C'].map(r => (
              <button key={r} className={`${styles.chip} ${filterRating === r ? styles.chipActive : ''}`}
                style={r && filterRating === r ? { background: RATING_BG[r], color: RATING_COLOR[r], borderColor: RATING_COLOR[r] } : {}}
                onClick={() => setFilterRating(r)}>
                {r || 'All'}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.studyList}>
          {studies.length === 0 && (
            <div className={styles.empty}>No studies yet. Click "+ New" to add your first chart study.</div>
          )}
          {studies.map((s: Study) => (
            <StudyCard
              key={s.id}
              study={s}
              selected={selected !== 'new' && selected?.id === s.id}
              onSelect={() => setSelected(s)}
            />
          ))}
        </div>
      </div>

      <div className={styles.main}>
        {selected === 'new' && (
          <StudyEditor study={null} options={options} onClose={() => setSelected(studies[0] ?? 'new')} />
        )}
        {selected && selected !== 'new' && (
          <StudyEditor key={(selected as Study).id} study={selected as Study} options={options} onClose={() => setSelected('new')} />
        )}
        {!selected && (
          <div className={styles.placeholder}>Select a study or create a new one</div>
        )}
      </div>
    </div>
  )
}
