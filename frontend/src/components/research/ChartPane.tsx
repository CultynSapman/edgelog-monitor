import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createChart, CrosshairMode, IChartApi, ISeriesApi, Time } from 'lightweight-charts'
import { format, subDays, addDays, parseISO, isWeekend } from 'date-fns'
import { useAppStore } from '../../store/appStore'
import { getResearchCandles, getResearchDrawings, upsertResearchDrawing, deleteResearchDrawing } from '../../services/api'
import {
  calcSMA, calcEMA, calcVWAP, calcBollinger, calcRSI, calcMACD,
  MinimalCandle, toTime,
} from '../../utils/chartMath'
import { GapZone, computeGapZones, drawGapZones } from '../../utils/gapZones'
import IndicatorMenu, { IndicatorConfig, DEFAULT_INDICATORS } from './IndicatorMenu'
import DrawingToolbar, { DrawingTool } from './DrawingToolbar'
import styles from './ChartPane.module.css'

type Frequency = '1s' | '5s' | '15s' | '30s' | '1min' | '5min' | '15min' | '1H' | '4H' | 'daily' | 'weekly'
const FREQUENCIES: Frequency[] = ['1s', '5s', '15s', '30s', '1min', '5min', '15min', '1H', '4H', 'daily', 'weekly']

function prevWeekday(dateStr: string): string {
  let d = subDays(parseISO(dateStr), 1)
  while (isWeekend(d)) d = subDays(d, 1)
  return format(d, 'yyyy-MM-dd')
}

function nextWeekday(dateStr: string, maxStr: string): string {
  let d = addDays(parseISO(dateStr), 1)
  while (isWeekend(d)) d = addDays(d, 1)
  const next = format(d, 'yyyy-MM-dd')
  return next <= maxStr ? next : maxStr
}

function getDateRange(freq: Frequency, chartDate: string): { from: string; to: string } {
  const todayStr = format(new Date(), 'yyyy-MM-dd')
  const isHistorical = chartDate < todayStr

  if (isHistorical) {
    const d = parseISO(chartDate)
    const to = format(addDays(d, 1), 'yyyy-MM-dd')
    let from: Date
    switch (freq) {
      case '1s': case '5s': case '15s': case '30s':
      case '1min': case '5min': case '15min': from = d; break
      case '1H':    from = subDays(d, 14);      break
      case '4H':    from = subDays(d, 120);     break
      case 'daily': from = subDays(d, 365 * 5); break
      case 'weekly':from = subDays(d, 365 * 10);break
      default:      from = d
    }
    return { from: format(from, 'yyyy-MM-dd'), to }
  }

  // Live (today) path
  const to = new Date()
  let from: Date
  switch (freq) {
    case '1s':    from = subDays(to, 1);        break
    case '5s':    from = subDays(to, 1);        break
    case '15s':   from = subDays(to, 1);        break
    case '30s':   from = subDays(to, 2);        break
    case '1min':  from = subDays(to, 3);        break
    case '5min':  from = subDays(to, 5);        break
    case '15min': from = subDays(to, 10);       break
    case '1H':    from = subDays(to, 60);       break
    case '4H':    from = subDays(to, 120);      break
    case 'daily': from = subDays(to, 365 * 5);  break
    case 'weekly':from = subDays(to, 365 * 10); break
    default:      from = subDays(to, 5)
  }
  if (freq === '1s' || freq === '5s' || freq === '15s' || freq === '30s') {
    const day = (from as Date).getDay()
    if (day === 0) from = subDays(from, 2)
    else if (day === 6) from = subDays(from, 1)
  }
  return { from: format(from, 'yyyy-MM-dd'), to: format(to, 'yyyy-MM-dd') }
}

interface Drawing {
  id: string
  type: 'hline' | 'segment' | 'ray' | 'rect' | 'text' | 'measure' | 'position_long' | 'position_short' | 'fibonacci'
  price1: number | null; price2: number | null
  time1: number | null;  time2: number | null
  color: string; line_width: number
  extend_left: boolean; extend_right: boolean
  text: string | null
}

function lineBoxIntersect(
  x1: number, y1: number, x2: number, y2: number, w: number, h: number,
): [number, number] | null {
  const dx = x2 - x1, dy = y2 - y1
  if (dx === 0 && dy === 0) return null
  const candidates: [number, number][] = []
  const ts = [
    dx !== 0 ? (0 - x1) / dx : Infinity, dx !== 0 ? (w - x1) / dx : Infinity,
    dy !== 0 ? (0 - y1) / dy : Infinity, dy !== 0 ? (h - y1) / dy : Infinity,
  ]
  for (const t of ts) {
    if (t <= 0) continue
    const ix = x1 + t * dx, iy = y1 + t * dy
    if (ix >= -1 && ix <= w + 1 && iy >= -1 && iy <= h + 1) candidates.push([ix, iy])
  }
  if (!candidates.length) return null
  candidates.sort((a, b) =>
    ((a[0]-x1)**2 + (a[1]-y1)**2) - ((b[0]-x1)**2 + (b[1]-y1)**2)
  )
  return candidates[0]
}

const LINE_COLORS = ['#D85A30', '#1D9E75', '#7F77DD', '#378ADD', '#BA7517', '#E8C84C', '#E84C8B', '#aaaaaa']

function pointToSegmentDist(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number,
): number {
  const dx = bx - ax, dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(px - ax, py - ay)
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

interface Props {
  symbol: string
  defaultFrequency?: Frequency
  onClose: () => void
  replayDate?: string
  /** When set, this component is date-controlled by the parent */
  controlledDate?: string
  onControlledDateChange?: (date: string) => void
  onSetAdvanceCb?: (cb: ((ts: number) => void) | null) => void
}

export default function ChartPane({ symbol, defaultFrequency = '1H', onClose, replayDate, controlledDate, onControlledDateChange, onSetAdvanceCb }: Props) {
  const theme = useAppStore(s => s.theme)
  const todayStr = format(new Date(), 'yyyy-MM-dd')
  const [frequency, setFrequency] = useState<Frequency>(defaultFrequency)
  const [chartDate, setChartDate] = useState(todayStr)

  // When controlled externally, keep internal state in sync so
  // unlinking doesn't cause a jarring date jump
  useEffect(() => {
    if (controlledDate !== undefined) setChartDate(controlledDate)
  }, [controlledDate])

  // Effective date: use parent's value when linked, own state otherwise
  const effectiveDate = controlledDate ?? chartDate

  // Single setter: updates internal state + propagates up when linked
  function setDate(d: string) {
    setChartDate(d)
    onControlledDateChange?.(d)
  }

  const [showGaps,      setShowGaps]      = useState(() => localStorage.getItem('cp_showGaps')      === '1')
  const [showDailySMAs, setShowDailySMAs] = useState(() => localStorage.getItem('cp_showDailySMAs') === '1')
  const [showATRBands,  setShowATRBands]  = useState(() => localStorage.getItem('cp_showATRBands')  === '1')
  const [atrExtension,  setATRExtension]  = useState<number | null>(null)

  const showGapsRef      = useRef(false)
  const gapZonesRef      = useRef<GapZone[]>([])
  const gapElsRef        = useRef<Map<string, SVGElement[]>>(new Map())
  const lowerCountRef    = useRef(0)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dailySMASeriesRef = useRef<Record<string, ISeriesApi<any>>>({})
  const atrMarkersRef    = useRef<Time[]>([])

  const [indicators, setIndicators] = useState<IndicatorConfig[]>(() => {
    try {
      const saved = localStorage.getItem('pane-indicators')
      if (saved) return JSON.parse(saved)
    } catch (_) {}
    return DEFAULT_INDICATORS
  })
  const [showIndicatorMenu, setShowIndicatorMenu] = useState(false)
  const [activeTool, setActiveTool]     = useState<DrawingTool>('select')
  const activeToolRef                   = useRef<DrawingTool>('select')
  const inProgressRef                   = useRef<{ type: DrawingTool; price1: number; time1: number } | null>(null)
  const previewElRef                    = useRef<SVGElement | null>(null)
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null)
  const selectedDrawingIdRef            = useRef<string | null>(null)
  const [contextMenu, setContextMenu]   = useState<{ x: number; y: number; drawing: Drawing } | null>(null)
  const scrollToRightRef                = useRef(true)   // scroll to newest bar on next data render

  // Flag a scroll-right whenever the data parameters change
  useEffect(() => {
    scrollToRightRef.current = true
  }, [symbol, frequency, effectiveDate, replayDate])

  useEffect(() => { activeToolRef.current = activeTool }, [activeTool])
  useEffect(() => { selectedDrawingIdRef.current = selectedDrawingId }, [selectedDrawingId])
  useEffect(() => {
    inProgressRef.current = null
    if (previewElRef.current) previewElRef.current.style.display = 'none'
  }, [activeTool])

  useEffect(() => {
    localStorage.setItem('pane-indicators', JSON.stringify(indicators))
  }, [indicators])
  const indicatorsRef = useRef(indicators)
  useEffect(() => { indicatorsRef.current = indicators }, [indicators])
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const indRef = useRef<Record<string, ISeriesApi<any>>>({})
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rsiLinesRef = useRef<Record<string, any[]>>({})
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const priceLinesRef = useRef<Map<string, any>>(new Map())
  const svgRef        = useRef<SVGSVGElement | null>(null)
  const svgElsRef     = useRef<Map<string, SVGElement[]>>(new Map())
  const drawingsRef   = useRef<Drawing[]>([])
  const rafRef             = useRef<number>(0)
  const legendRef          = useRef<HTMLDivElement | null>(null)
  const rawCandlesRef      = useRef<MinimalCandle[]>([])
  const replayLastCountRef = useRef<number>(-1)

  const { from, to } = replayDate
    ? { from: replayDate, to: format(addDays(parseISO(replayDate), 1), 'yyyy-MM-dd') }
    : getDateRange(frequency, effectiveDate)

  const candlesQuery = useQuery({
    queryKey: ['chartpane-candles', symbol, frequency, replayDate ?? effectiveDate],
    queryFn: () => getResearchCandles(symbol, frequency, from, to),
    enabled: !!symbol,
    staleTime: 60_000,
  })

  const gapCandlesQuery = useQuery({
    queryKey: ['cp-gap-candles', symbol],
    queryFn: () => getResearchCandles(
      symbol,
      'daily',
      format(subDays(new Date(), 365 * 3), 'yyyy-MM-dd'),
      format(new Date(), 'yyyy-MM-dd'),
    ),
    enabled: !!symbol && (showGaps || showDailySMAs),
    staleTime: 60_000,
  })

  const drawingsQuery = useQuery({
    queryKey: ['research-drawings', symbol],
    queryFn: () => getResearchDrawings(symbol),
    enabled: !!symbol,
  })

  const queryClient = useQueryClient()

  const upsertMutation = useMutation({
    mutationFn: (data: Partial<Drawing>) => upsertResearchDrawing(symbol, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['research-drawings', symbol] }),
  })
  const upsertMutationRef = useRef(upsertMutation)
  useEffect(() => { upsertMutationRef.current = upsertMutation })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteResearchDrawing(symbol, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['research-drawings', symbol] }),
  })
  const deleteMutationRef = useRef(deleteMutation)
  useEffect(() => { deleteMutationRef.current = deleteMutation })

  // Sync hlines → native LWC price lines
  const syncPriceLines = useCallback(() => {
    const cs = candleSeriesRef.current
    if (!cs) return
    const hlines = drawingsRef.current.filter(d => d.type === 'hline')
    const activeIds = new Set(hlines.map(d => d.id))
    priceLinesRef.current.forEach((pl, id) => {
      if (!activeIds.has(id)) {
        try { cs.removePriceLine(pl) } catch (_) {}
        priceLinesRef.current.delete(id)
      }
    })
    hlines.forEach(d => {
      if (priceLinesRef.current.has(d.id)) {
        try { priceLinesRef.current.get(d.id).applyOptions({ price: d.price1 ?? 0, color: d.color, lineWidth: d.line_width }) } catch (_) {}
      } else {
        try {
          const pl = cs.createPriceLine({ price: d.price1 ?? 0, color: d.color, lineWidth: d.line_width as 1|2|3|4, lineStyle: 0, axisLabelVisible: true, title: '' })
          priceLinesRef.current.set(d.id, pl)
        } catch (_) {}
      }
    })
  }, [])

  useEffect(() => {
    if (drawingsQuery.data) {
      drawingsRef.current = drawingsQuery.data
      syncPriceLines()
    }
  }, [drawingsQuery.data, syncPriceLines])

  // ── Persist toggle prefs ──────────────────────────────────────────────────
  useEffect(() => { showGapsRef.current = showGaps; localStorage.setItem('cp_showGaps', showGaps ? '1' : '0') }, [showGaps])
  useEffect(() => { localStorage.setItem('cp_showDailySMAs', showDailySMAs ? '1' : '0') }, [showDailySMAs])
  useEffect(() => { localStorage.setItem('cp_showATRBands',  showATRBands  ? '1' : '0') }, [showATRBands])

  // ── Compute gap zones from daily candles ──────────────────────────────────
  useEffect(() => {
    if (!gapCandlesQuery.data?.candles?.length) { gapZonesRef.current = []; return }
    gapZonesRef.current = computeGapZones(gapCandlesQuery.data.candles)
  }, [gapCandlesQuery.data])

  // ── ATR markers on candle series ─────────────────────────────────────────
  function refreshMarkers() {
    const cs = candleSeriesRef.current
    if (!cs) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(cs as any).setMarkers(
      atrMarkersRef.current.map(t => ({
        time: t, position: 'aboveBar' as const,
        color: '#FBBF24', shape: 'circle' as const, text: '', size: 1,
      }))
    )
  }

  // ── Daily SMA overlay ────────────────────────────────────────────────────
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    Object.keys(dailySMASeriesRef.current).forEach(key => {
      try { chart.removeSeries(dailySMASeriesRef.current[key]) } catch (_) {}
      delete dailySMASeriesRef.current[key]
    })
    const isIntraday = frequency !== 'daily' && frequency !== 'weekly'
    const dailyCandles: MinimalCandle[] | undefined = gapCandlesQuery.data?.candles
    const intradayCandles: MinimalCandle[] | undefined = candlesQuery.data?.candles
    if (!showDailySMAs || !isIntraday || !dailyCandles?.length || !intradayCandles?.length) return
    const toETDate = (ts: string): string => {
      const d = new Date(ts)
      const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
      const p = Object.fromEntries(fmt.formatToParts(d).map(pp => [pp.type, pp.value]))
      return `${p.year}-${p.month}-${p.day}`
    }
    const buildSMAMap = (period: number): Map<string, number> => {
      const map = new Map<string, number>()
      if (dailyCandles.length < period) return map
      let sum = dailyCandles.slice(0, period).reduce((s, c) => s + c.close, 0)
      map.set(toETDate(dailyCandles[period - 1].timestamp), sum / period)
      for (let i = period; i < dailyCandles.length; i++) {
        sum = sum - dailyCandles[i - period].close + dailyCandles[i].close
        map.set(toETDate(dailyCandles[i].timestamp), sum / period)
      }
      return map
    }
    const buildLineData = (smaMap: Map<string, number>): Array<{ time: Time; value: number }> => {
      const sortedDates = [...smaMap.keys()].sort()
      const result: Array<{ time: Time; value: number }> = []
      let lastValue: number | null = null
      for (const candle of intradayCandles) {
        const etDate = toETDate(candle.timestamp)
        let value = smaMap.get(etDate)
        if (value === undefined) {
          const prev = sortedDates.findLast(d => d <= etDate)
          value = prev ? smaMap.get(prev) : undefined
        }
        if (value !== undefined) { result.push({ time: toTime(candle.timestamp), value }); lastValue = value }
        else if (lastValue !== null) result.push({ time: toTime(candle.timestamp), value: lastValue })
      }
      return result
    }
    const SMA_CONFIGS = [
      { period: 10, color: '#f59e0b' }, { period: 20, color: '#3b82f6' },
      { period: 50, color: '#f87171' }, { period: 100, color: '#1D9E75' }, { period: 200, color: '#D85A30' },
    ]
    SMA_CONFIGS.forEach(({ period, color }) => {
      const smaMap = buildSMAMap(period)
      if (!smaMap.size) return
      const lineData = buildLineData(smaMap)
      if (!lineData.length) return
      const series = chart.addLineSeries({ color, lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: true, title: `D${period}`, autoscaleInfoProvider: () => null })
      series.setData(lineData)
      dailySMASeriesRef.current[`d${period}`] = series
    })
  }, [showDailySMAs, frequency, gapCandlesQuery.data, candlesQuery.data]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── ATR extension highlight (daily only) ────────────────────────────────
  useEffect(() => {
    const candles: MinimalCandle[] = candlesQuery.data?.candles ?? []
    const isDaily = frequency === 'daily'
    if (!showATRBands || !isDaily || candles.length < 50) {
      atrMarkersRef.current = []; setATRExtension(null); refreshMarkers(); return
    }
    const SMA_P = 50, ATR_P = 20
    const toETDate = (ts: string): string => {
      const d = new Date(ts)
      const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
      const p = Object.fromEntries(fmt.formatToParts(d).map(pp => [pp.type, pp.value]))
      return `${p.year}-${p.month}-${p.day}`
    }
    const sma50: number[] = new Array(candles.length).fill(0)
    let smaSum = candles.slice(0, SMA_P).reduce((s, c) => s + c.close, 0)
    sma50[SMA_P - 1] = smaSum / SMA_P
    for (let i = SMA_P; i < candles.length; i++) { smaSum = smaSum - candles[i - SMA_P].close + candles[i].close; sma50[i] = smaSum / SMA_P }
    const atr14: number[] = new Array(candles.length).fill(0)
    let hlSum = candles.slice(0, ATR_P).reduce((s, c) => s + (c.high - c.low), 0)
    atr14[ATR_P - 1] = hlSum / ATR_P
    for (let i = ATR_P; i < candles.length; i++) { hlSum = hlSum - (candles[i - ATR_P].high - candles[i - ATR_P].low) + (candles[i].high - candles[i].low); atr14[i] = hlSum / ATR_P }
    const extMarkers: Time[] = []; let currentExt: number | null = null
    for (let i = SMA_P - 1; i < candles.length; i++) {
      if (atr14[i] === 0) continue
      const dist = (candles[i].close - sma50[i]) / atr14[i]
      if (Math.abs(dist) >= 7) extMarkers.push(toETDate(candles[i].timestamp) as unknown as Time)
      if (i === candles.length - 1) currentExt = dist
    }
    atrMarkersRef.current = extMarkers; setATRExtension(currentExt); refreshMarkers()
  }, [candlesQuery.data, showATRBands, frequency]) // eslint-disable-line react-hooks/exhaustive-deps

  const isDark = () =>
    theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  // ── Chart lifecycle ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current || !symbol) return
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    if (chartRef.current) { chartRef.current.remove(); chartRef.current = null }
    if (svgRef.current) { svgRef.current.remove(); svgRef.current = null }
    svgElsRef.current.forEach(els => els.forEach(el => el.remove()))
    svgElsRef.current.clear()
    indRef.current = {}
    rsiLinesRef.current = {}
    priceLinesRef.current = new Map()

    const dark = isDark()
    const chart = createChart(containerRef.current, {
      width:  containerRef.current.clientWidth,
      height: containerRef.current.clientHeight || 600,
      layout: {
        background: { color: dark ? '#0f0f0f' : '#ffffff' },
        textColor:  dark ? '#9ca3af' : '#374151',
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: dark ? '#1f2937' : '#f3f4f6' },
        horzLines: { color: dark ? '#1f2937' : '#f3f4f6' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: dark ? '#374151' : '#e5e7eb' },
      timeScale: { borderColor: dark ? '#374151' : '#e5e7eb', timeVisible: true, secondsVisible: false, rightOffset: 10 },
    })

    const cs = chart.addCandlestickSeries({
      upColor:   '#1D9E75', downColor:   '#D85A30',
      borderUpColor: '#1D9E75', borderDownColor: '#D85A30',
      wickUpColor:   '#1D9E75', wickDownColor:   '#D85A30',
    })
    chartRef.current       = chart
    candleSeriesRef.current = cs

    // ── Crosshair legend ──────────────────────────────────────────────────
    const legendEl = document.createElement('div')
    Object.assign(legendEl.style, {
      position: 'absolute', top: '12px', left: '12px', zIndex: '10',
      pointerEvents: 'none', fontFamily: 'var(--font-mono)', fontSize: '11px',
      color: 'var(--text-primary)', display: 'none', flexDirection: 'column', gap: '4px',
    })
    containerRef.current.appendChild(legendEl)
    legendRef.current = legendEl

    chart.subscribeCrosshairMove((param) => {
      // offChart gates the LEGEND (needs a real candle to show OHLCV)
      const offChart = !param.time || param.point === undefined || param.point.x < 0 || param.point.y < 0
      // offDraw only gates the drawing PREVIEW — allows empty future/past space
      const offDraw  = param.point === undefined || param.point.x < 0 || param.point.y < 0

      // ── Legend ────────────────────────────────────────────────────────────
      const legend = legendRef.current
      if (legend) {
        if (offChart) {
          legend.style.display = 'none'
        } else {
          legend.style.display = 'flex'
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const data = param.seriesData.get(cs) as any
          let html = ''
          if (data && data.open !== undefined) {
            html += `<div style="display:flex;gap:8px;margin-bottom:4px;">`
            html += `<span>O: ${data.open.toFixed(2)}</span>`
            html += `<span>H: ${data.high.toFixed(2)}</span>`
            html += `<span>L: ${data.low.toFixed(2)}</span>`
            html += `<span>C: ${data.close.toFixed(2)}</span>`
            html += `</div>`
          }
          html += `<div style="display:flex;gap:12px;flex-wrap:wrap;">`
          indicatorsRef.current.filter(i => i.active).forEach(ind => {
            if (ind.type === 'Volume' && indRef.current[ind.id]) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const v = param.seriesData.get(indRef.current[ind.id]) as any
              if (v !== undefined && v.value) html += `<span style="color:${ind.color}">Vol: ${(v.value || v).toLocaleString()}</span>`
            } else if (ind.type === 'MACD' && indRef.current[`${ind.id}_macd`]) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const m = param.seriesData.get(indRef.current[`${ind.id}_macd`]) as any
              if (m !== undefined && m.value !== undefined) html += `<span style="color:${ind.color}">MACD: ${(m.value || m).toFixed(2)}</span>`
            } else if (ind.type === 'BB' && indRef.current[`${ind.id}_upper`]) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const u = param.seriesData.get(indRef.current[`${ind.id}_upper`]) as any
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const l = param.seriesData.get(indRef.current[`${ind.id}_lower`]) as any
              if (u !== undefined && l !== undefined && u.value !== undefined)
                html += `<span style="color:${ind.color}">BB(${ind.period}): ${(u.value||u).toFixed(2)} / ${(l.value||l).toFixed(2)}</span>`
            } else if (indRef.current[ind.id]) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const v = param.seriesData.get(indRef.current[ind.id]) as any
              if (v !== undefined && v.value !== undefined)
                html += `<span style="color:${ind.color}">${ind.type}${ind.period ? `(${ind.period})` : ''}: ${(v.value || v).toFixed(2)}</span>`
            }
          })
          html += `</div>`
          legend.innerHTML = html
        }
      }

      // ── Drawing preview ───────────────────────────────────────────────────
      const tool   = activeToolRef.current
      const inProg = inProgressRef.current
      const svg    = svgRef.current
      if (!svg || !inProg || tool === 'select' || offDraw) {
        if (previewElRef.current) previewElRef.current.style.display = 'none'
        return
      }
      const x1 = chart.timeScale().timeToCoordinate((inProg.time1 / 1000) as Time)
      const y1c = cs.priceToCoordinate(inProg.price1)
      if (x1 === null || y1c === null) return
      const x2 = param.point.x, y2 = param.point.y
      const w  = containerRef.current!.clientWidth
      const h  = containerRef.current!.clientHeight || 600
      const needRect = tool === 'rect' || tool === 'measure'
      if (!previewElRef.current || (needRect ? previewElRef.current.tagName !== 'rect' : previewElRef.current.tagName === 'line')) {
        if (previewElRef.current) previewElRef.current.remove()
        const el = document.createElementNS('http://www.w3.org/2000/svg', needRect ? 'rect' : 'line')
        el.setAttribute('stroke', '#D85A30'); el.setAttribute('stroke-width', '1')
        el.setAttribute('stroke-dasharray', '5 3'); el.setAttribute('opacity', '0.7')
        if (needRect) el.setAttribute('fill', '#D85A3022')
        else el.setAttribute('fill', 'none')
        svg.appendChild(el)
        previewElRef.current = el
      }
      const el = previewElRef.current
      el.style.display = ''
      if (needRect) {
        el.setAttribute('x', String(Math.min(x1, x2)));  el.setAttribute('y', String(Math.min(y1c, y2)))
        el.setAttribute('width', String(Math.abs(x2 - x1))); el.setAttribute('height', String(Math.abs(y2 - y1c)))
      } else {
        let ex2 = x2, ey2 = y2
        if (tool === 'ray') {
          const fwd = lineBoxIntersect(x1 as number, y1c as number, x2, y2, w, h)
          if (fwd) { ex2 = fwd[0]; ey2 = fwd[1] }
        }
        el.setAttribute('x1', String(x1)); el.setAttribute('y1', String(y1c))
        el.setAttribute('x2', String(ex2)); el.setAttribute('y2', String(ey2))
      }
    })

    // ── Click: create drawings ────────────────────────────────────────────
    chart.subscribeClick((param) => {
      const tool = activeToolRef.current
      if (tool === 'select' || !param.point) return
      const rawTime = (param.time as number | undefined)
        ?? (chart.timeScale().coordinateToTime(param.point.x) as number | null)
      if (!rawTime) return
      const price = cs.coordinateToPrice(param.point.y)
      if (price === null) return
      const timeMs = rawTime * 1000

      if (tool === 'hline') {
        const drawing: Drawing = {
          id: crypto.randomUUID(), type: 'hline',
          price1: price, price2: null, time1: null, time2: null,
          color: '#D85A30', line_width: 1, extend_left: false, extend_right: true, text: null,
        }
        drawingsRef.current = [...drawingsRef.current, drawing]
        syncPriceLines()
        upsertMutationRef.current.mutate(drawing)
      } else if (tool === 'text') {
        const text = prompt('Enter text:')
        if (!text) return
        const drawing: Drawing = {
          id: crypto.randomUUID(), type: 'text',
          price1: price, price2: null, time1: timeMs, time2: null,
          color: '#D85A30', line_width: 1, extend_left: false, extend_right: true, text,
        }
        drawingsRef.current = [...drawingsRef.current, drawing]
        upsertMutationRef.current.mutate(drawing)
      } else {
        if (!inProgressRef.current) {
          inProgressRef.current = { type: tool, price1: price, time1: timeMs }
        } else {
          const { type, price1, time1 } = inProgressRef.current
          inProgressRef.current = null
          if (previewElRef.current) previewElRef.current.style.display = 'none'
          let textVal = null
          if (type === 'position_long' || type === 'position_short') {
            const stopPrice = type === 'position_long'
              ? price1 - (price - price1)
              : price1 + (price1 - price)
            textVal = JSON.stringify({ stop: stopPrice })
          }
          const drawing: Drawing = {
            id: crypto.randomUUID(), type: type as Drawing['type'],
            price1, price2: price, time1, time2: timeMs,
            color: '#D85A30', line_width: 1, extend_left: false, extend_right: true, text: textVal,
          }
          drawingsRef.current = [...drawingsRef.current, drawing]
          upsertMutationRef.current.mutate(drawing)
        }
      }
    })

    // ── SVG overlay for drawings ───────────────────────────────────────────
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:3'
    svg.setAttribute('width', '100%')
    svg.setAttribute('height', String(containerRef.current.clientHeight || 600))
    containerRef.current.style.position = 'relative'
    containerRef.current.appendChild(svg)
    svgRef.current = svg

    // ── RAF draw loop ──────────────────────────────────────────────────────
    function rafLoop() {
      rafRef.current = requestAnimationFrame(rafLoop)
      if (!chartRef.current || !svgRef.current || !containerRef.current) return
      const svg = svgRef.current
      const w   = containerRef.current.clientWidth
      const h   = containerRef.current.clientHeight || 600
      const ts  = chart.timeScale()
      const ps  = candleSeriesRef.current

      const activeIds = new Set(drawingsRef.current.map(d => d.id))
      svgElsRef.current.forEach((els, id) => {
        if (!activeIds.has(id)) { els.forEach(el => el.remove()); svgElsRef.current.delete(id) }
      })

      drawingsRef.current.forEach(d => {
        if (d.type === 'hline') return  // rendered by native price line

        let els = svgElsRef.current.get(d.id)

        if (d.type === 'segment' || d.type === 'ray') {
          if (!els) {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
            svg.appendChild(line); els = [line]; svgElsRef.current.set(d.id, els)
          }
          const y1 = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const y2 = ps?.priceToCoordinate(d.price2 ?? 0) ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const el = els[0] as SVGLineElement
          if (y1 === null || x1 === null || y2 === null || x2 === null) { el.style.display = 'none'; return }
          el.style.display = ''
          let ex2 = x2, ey2 = y2
          if (d.type === 'ray') {
            const fwd = lineBoxIntersect(x1 as number, y1 as number, x2 as number, y2 as number, w, h)
            if (fwd) { ex2 = fwd[0] as typeof x1; ey2 = fwd[1] as typeof y1 }
          }
          el.setAttribute('x1', String(x1)); el.setAttribute('y1', String(y1))
          el.setAttribute('x2', String(ex2)); el.setAttribute('y2', String(ey2))
          el.setAttribute('stroke', d.color); el.setAttribute('stroke-width', String(d.line_width))

        } else if (d.type === 'rect') {
          if (!els) {
            const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            svg.appendChild(rect); els = [rect]; svgElsRef.current.set(d.id, els)
          }
          const y1 = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const y2 = ps?.priceToCoordinate(d.price2 ?? 0) ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const el = els[0] as SVGRectElement
          if (y1 === null || x1 === null || y2 === null || x2 === null) { el.style.display = 'none'; return }
          el.style.display = ''
          el.setAttribute('x', String(Math.min(x1, x2))); el.setAttribute('y', String(Math.min(y1, y2)))
          el.setAttribute('width', String(Math.abs(x2 - x1))); el.setAttribute('height', String(Math.abs(y2 - y1)))
          el.setAttribute('fill', d.color + '22'); el.setAttribute('stroke', d.color)
          el.setAttribute('stroke-width', String(d.line_width))

        } else if (d.type === 'text') {
          if (!els) {
            const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
            fo.setAttribute('width', '200'); fo.setAttribute('height', '40')
            const div = document.createElement('div')
            div.style.cssText = 'font-size:12px;white-space:nowrap;pointer-events:none;color:' + d.color
            div.textContent = d.text ?? ''
            fo.appendChild(div); svg.appendChild(fo); els = [fo]; svgElsRef.current.set(d.id, els)
          }
          const y = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const x = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const el = els[0] as SVGForeignObjectElement
          if (y === null || x === null) { el.style.display = 'none'; return }
          el.style.display = ''; el.setAttribute('x', String(x)); el.setAttribute('y', String(y - 16))

        } else if (d.type === 'fibonacci') {
          if (!els) {
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g')
            const levels = [0, 0.382, 0.5, 0.618, 1]
            levels.forEach(() => { const l = document.createElementNS('http://www.w3.org/2000/svg', 'line'); group.appendChild(l) })
            const ml = document.createElementNS('http://www.w3.org/2000/svg', 'line')
            ml.setAttribute('stroke-dasharray', '4 4'); group.appendChild(ml)
            levels.forEach(() => {
              const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
              fo.setAttribute('width', '50'); fo.setAttribute('height', '16'); fo.style.overflow = 'visible'
              const div = document.createElement('div')
              div.style.cssText = 'font-size:10px;color:rgba(255,255,255,0.8);white-space:nowrap;pointer-events:none'
              fo.appendChild(div); group.appendChild(fo)
            })
            svg.appendChild(group); els = [group]; svgElsRef.current.set(d.id, els)
          }
          const y1 = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const y2 = ps?.priceToCoordinate(d.price2 ?? 0) ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const group = els[0] as SVGGElement
          if (y1 === null || x1 === null || y2 === null || x2 === null || d.price1 == null || d.price2 == null) { group.style.display = 'none'; return }
          group.style.display = ''
          const levels = [0, 0.382, 0.5, 0.618, 1]
          const children = group.children
          for (let i = 0; i < levels.length; i++) {
            const price = d.price1 + (d.price2 - d.price1) * levels[i]
            const y = ps?.priceToCoordinate(price) ?? 0
            const line = children[i] as SVGLineElement
            line.setAttribute('x1', String(x1)); line.setAttribute('y1', String(y))
            line.setAttribute('x2', String(w));  line.setAttribute('y2', String(y))
            line.setAttribute('stroke', d.color); line.setAttribute('stroke-width', String(Math.max(0.5, d.line_width * 0.7)))
            const fo = children[6 + i] as SVGForeignObjectElement
            fo.setAttribute('x', String(x1)); fo.setAttribute('y', String(y - 14))
            ;(fo.firstElementChild as HTMLDivElement).textContent = levels[i].toString()
            ;(fo.firstElementChild as HTMLDivElement).style.color = d.color
          }
          const mainLine = children[5] as SVGLineElement
          mainLine.setAttribute('x1', String(x1)); mainLine.setAttribute('y1', String(y1))
          mainLine.setAttribute('x2', String(x2)); mainLine.setAttribute('y2', String(y2))
          mainLine.setAttribute('stroke', d.color); mainLine.setAttribute('stroke-width', '1')

        } else if (d.type === 'position_long' || d.type === 'position_short') {
          if (!els) {
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g')
            const rewardRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            const riskRect   = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            rewardRect.setAttribute('fill', 'rgba(29,158,117,0.25)')
            riskRect.setAttribute('fill',   'rgba(216,90,48,0.25)')
            const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
            fo.setAttribute('width', '140'); fo.setAttribute('height', '50'); fo.style.overflow = 'visible'
            const div = document.createElement('div')
            div.style.cssText = 'position:absolute;background:rgba(0,0,0,0.7);color:white;padding:4px 8px;border-radius:4px;font-size:11px;font-weight:500;white-space:nowrap;transform:translate(-50%,-50%);pointer-events:none;border:1px solid rgba(255,255,255,0.1);display:flex;flex-direction:column;align-items:center;gap:2px'
            for (let i = 0; i < 3; i++) div.appendChild(document.createElement('div'))
            fo.appendChild(div); group.appendChild(rewardRect); group.appendChild(riskRect); group.appendChild(fo)
            svg.appendChild(group); els = [group]; svgElsRef.current.set(d.id, els)
          }
          const entryPrice  = d.price1 ?? 0
          const targetPrice = d.price2 ?? 0
          let stopPrice = entryPrice
          try { if (d.text) stopPrice = JSON.parse(d.text).stop ?? stopPrice } catch (_) { stopPrice = d.type === 'position_long' ? entryPrice - (targetPrice - entryPrice) : entryPrice + (entryPrice - targetPrice) }
          const yEntry  = ps?.priceToCoordinate(entryPrice)  ?? null
          const yTarget = ps?.priceToCoordinate(targetPrice) ?? null
          const yStop   = ps?.priceToCoordinate(stopPrice)   ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const group = els[0] as SVGGElement
          if (yEntry === null || yTarget === null || yStop === null || x1 === null || x2 === null) { group.style.display = 'none'; return }
          group.style.display = ''
          const rx = Math.min(x1, x2), rw = Math.max(Math.abs(x2 - x1), 1)
          const rewardRect = group.children[0] as SVGRectElement
          const riskRect   = group.children[1] as SVGRectElement
          rewardRect.setAttribute('x', String(rx)); rewardRect.setAttribute('y', String(Math.min(yEntry, yTarget)))
          rewardRect.setAttribute('width', String(rw)); rewardRect.setAttribute('height', String(Math.max(Math.abs(yTarget - yEntry), 1)))
          riskRect.setAttribute('x', String(rx)); riskRect.setAttribute('y', String(Math.min(yEntry, yStop)))
          riskRect.setAttribute('width', String(rw)); riskRect.setAttribute('height', String(Math.max(Math.abs(yStop - yEntry), 1)))
          const fo = group.children[2] as SVGForeignObjectElement
          fo.setAttribute('x', String(rx + rw / 2)); fo.setAttribute('y', String(yEntry))
          const div = fo.firstElementChild as HTMLDivElement
          const riskDist   = Math.abs(entryPrice - stopPrice)
          const rewardDist = Math.abs(targetPrice - entryPrice)
          div.children[0].textContent = `RR: ${riskDist > 0 ? (rewardDist / riskDist).toFixed(2) : '?'}`
          div.children[1].textContent = `${targetPrice.toFixed(2)} (${(rewardDist / entryPrice * 100).toFixed(2)}%)`
          ;(div.children[1] as HTMLElement).style.color = '#1D9E75'
          div.children[2].textContent = `${stopPrice.toFixed(2)} (-${(riskDist / entryPrice * 100).toFixed(2)}%)`
          ;(div.children[2] as HTMLElement).style.color = '#D85A30'
        }
      })

      // ── Gap zone overlay ──────────────────────────────────────────────────
      if (showGapsRef.current && ps) {
        const gapMaxY = h * (1 - 0.15 * lowerCountRef.current)
        drawGapZones(gapZonesRef.current, ts, ps, svg, gapElsRef.current, true, w, h, gapMaxY)
      } else if (!showGapsRef.current && gapElsRef.current.size > 0) {
        gapElsRef.current.forEach(els => els.forEach(e => e.remove()))
        gapElsRef.current.clear()
      }
    }
    rafLoop()

    const ro = new ResizeObserver(() => {
      if (chartRef.current && containerRef.current) {
        chartRef.current.applyOptions({
          width:  containerRef.current.clientWidth,
          height: containerRef.current.clientHeight || 600,
        })
        if (svgRef.current) svgRef.current.setAttribute('height', String(containerRef.current.clientHeight || 600))
      }
    })
    ro.observe(containerRef.current)

    return () => {
      cancelAnimationFrame(rafRef.current)
      ro.disconnect()
      if (chartRef.current)  { chartRef.current.remove();  chartRef.current  = null }
      if (svgRef.current)    { svgRef.current.remove();    svgRef.current    = null }
      if (legendRef.current) { legendRef.current.remove(); legendRef.current = null }
      if (previewElRef.current) { previewElRef.current.remove(); previewElRef.current = null }
      svgElsRef.current.forEach(els => els.forEach(el => el.remove()))
      svgElsRef.current.clear()
    }
  }, [symbol, theme]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Candles + indicators ─────────────────────────────────────────────────
  useEffect(() => {
    if (!candleSeriesRef.current || !candlesQuery.data || !chartRef.current) return
    const rawCandles: MinimalCandle[] = candlesQuery.data?.candles ?? []
    rawCandlesRef.current = rawCandles
    const candles = rawCandles
    const chart = chartRef.current
    const cs    = candleSeriesRef.current

    try {
      cs.setData(candles.map(c => ({
        time: toTime(c.timestamp),
        open: c.open, high: c.high, low: c.low, close: c.close,
      })))

      // Scroll to the rightmost candle on data-parameter changes; skip during replay
      if (scrollToRightRef.current && !replayDate) {
        scrollToRightRef.current = false
        chart.timeScale().scrollToRealTime()
      }

      const activeInds = indicators.filter(i => i.active)
      const activeKeys = new Set(activeInds.flatMap(i =>
        i.type === 'BB'   ? [`${i.id}_upper`, `${i.id}_mid`, `${i.id}_lower`]
        : i.type === 'MACD' ? [`${i.id}_macd`, `${i.id}_sig`, `${i.id}_hist`]
        : [i.id]
      ))
      Object.keys(indRef.current).forEach(key => {
        if (!activeKeys.has(key)) {
          try { chart.removeSeries(indRef.current[key]) } catch (_) {}
          delete indRef.current[key]
        }
      })

      const lowerScaleIds = new Set<string>()
      activeInds.forEach(ind => {
        if (ind.type === 'Volume') {
          lowerScaleIds.add(ind.id)
          if (!indRef.current[ind.id]) {
            indRef.current[ind.id] = chart.addHistogramSeries({
              color: ind.color + '40', priceFormat: { type: 'volume' },
              priceScaleId: ind.id, lastValueVisible: false, priceLineVisible: false,
            })
            chart.priceScale(ind.id).applyOptions({ visible: false })
          }
          indRef.current[ind.id].setData(candles.map(c => ({
            time: toTime(c.timestamp), value: c.volume,
            color: c.close >= c.open ? ind.color + '40' : '#D85A3040',
          })))

        } else if (ind.type === 'VWAP') {
          if (!indRef.current[ind.id])
            indRef.current[ind.id] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
          indRef.current[ind.id].setData(calcVWAP(candles))

        } else if (ind.type === 'SMA') {
          if (!indRef.current[ind.id])
            indRef.current[ind.id] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
          indRef.current[ind.id].setData(calcSMA(candles, ind.period || 20))

        } else if (ind.type === 'EMA') {
          if (!indRef.current[ind.id])
            indRef.current[ind.id] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
          indRef.current[ind.id].setData(calcEMA(candles, ind.period || 20))

        } else if (ind.type === 'BB' && candles.length >= (ind.period || 20)) {
          const bb = calcBollinger(candles, ind.period ?? 20, ind.mult ?? 2)
          if (!indRef.current[`${ind.id}_upper`]) {
            const o = { lineWidth: 1 as const, priceLineVisible: false, lastValueVisible: false }
            indRef.current[`${ind.id}_upper`] = chart.addLineSeries({ ...o, color: ind.color })
            indRef.current[`${ind.id}_mid`]   = chart.addLineSeries({ ...o, color: ind.color, lineStyle: 2 })
            indRef.current[`${ind.id}_lower`] = chart.addLineSeries({ ...o, color: ind.color })
          }
          indRef.current[`${ind.id}_upper`].setData(bb.upper)
          indRef.current[`${ind.id}_mid`].setData(bb.mid)
          indRef.current[`${ind.id}_lower`].setData(bb.lower)

        } else if (ind.type === 'RSI' && candles.length >= (ind.period || 14) + 1) {
          lowerScaleIds.add(ind.id)
          if (!indRef.current[ind.id]) {
            indRef.current[ind.id] = chart.addLineSeries({
              color: ind.color, lineWidth: 1, priceLineVisible: false,
              lastValueVisible: true, priceScaleId: ind.id,
            })
            chart.priceScale(ind.id).applyOptions({ visible: true, borderVisible: false })
          }
          const ob = ind.obLevel ?? 70, os = ind.osLevel ?? 30
          indRef.current[ind.id].setData(
            calcRSI(candles, ind.period || 14).map(pt => ({
              ...pt,
              color: pt.value >= ob ? (ind.obColor ?? '#ef4444')
                : pt.value <= os ? (ind.osColor ?? '#22c55e')
                : ind.color,
            }))
          )
          for (const pl of rsiLinesRef.current[ind.id] ?? []) {
            try { indRef.current[ind.id].removePriceLine(pl) } catch (_) {}
          }
          rsiLinesRef.current[ind.id] = [
            indRef.current[ind.id].createPriceLine({ price: ob, color: ind.obColor ?? '#ef4444', lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' }),
            indRef.current[ind.id].createPriceLine({ price: os, color: ind.osColor ?? '#22c55e', lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' }),
          ]

        } else if (ind.type === 'MACD' && candles.length >= (ind.slow || 26)) {
          lowerScaleIds.add(ind.id)
          const m = calcMACD(candles, ind.fast || 12, ind.slow || 26, ind.signal || 9)
          if (!indRef.current[`${ind.id}_macd`]) {
            indRef.current[`${ind.id}_macd`] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, priceScaleId: ind.id })
            indRef.current[`${ind.id}_sig`]  = chart.addLineSeries({ color: '#f87171',  lineWidth: 1, priceLineVisible: false, lastValueVisible: true, priceScaleId: ind.id })
            indRef.current[`${ind.id}_hist`] = chart.addHistogramSeries({ color: ind.color + '80', priceScaleId: ind.id, lastValueVisible: false, priceLineVisible: false })
            chart.priceScale(ind.id).applyOptions({ visible: true, borderVisible: false })
          }
          indRef.current[`${ind.id}_macd`].setData(m.macd)
          indRef.current[`${ind.id}_sig`].setData(m.signal)
          indRef.current[`${ind.id}_hist`].setData(
            m.histogram.map(bar => ({ ...bar, color: bar.value >= 0 ? '#1D9E7580' : '#D85A3080' }))
          )
        }
      })

      // ── Scale margins ─────────────────────────────────────────────────────
      const lowerCount = lowerScaleIds.size
      lowerCountRef.current = lowerCount
      if (lowerCount === 0) {
        chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.05, bottom: 0 } })
      } else {
        chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.05, bottom: 0.15 * lowerCount } })
        const margin = 0.15
        const totalMargins = margin * lowerCount
        let i = 0
        lowerScaleIds.forEach(id => {
          const bottomBase = totalMargins - (i * margin) - margin
          const topBase    = 1 - totalMargins + (i * margin)
          chart.priceScale(id).applyOptions({ scaleMargins: { top: topBase, bottom: bottomBase } })
          i++
        })
      }
      // ── Register pane advance callback for replay sync ─────────────────────
      if (onSetAdvanceCb) {
        replayLastCountRef.current = -1
        // Pre-parse timestamps once so the hot callback never creates Date objects
        const parsedMs: number[] = rawCandles.map(c => new Date(c.timestamp).getTime())
        onSetAdvanceCb((ts: number) => {
          // Binary-search for the insertion point instead of filter (O(log n) vs O(n))
          let lo = 0, hi = parsedMs.length
          if (ts > 0) {
            while (lo < hi) {
              const mid = (lo + hi) >> 1
              if (parsedMs[mid] <= ts) lo = mid + 1
              else hi = mid
            }
          } else {
            lo = parsedMs.length
          }
          const count = lo
          if (count === replayLastCountRef.current) return  // no new bar — skip
          const prevCount = replayLastCountRef.current
          replayLastCountRef.current = count

          const cs2    = candleSeriesRef.current
          const chart2 = chartRef.current
          if (!cs2 || !chart2) return

          // ── Fast path: single new bar — use update() instead of setData()
          // setData() with thousands of 1s bars is O(n) and blocks the main thread
          // for ~1.5 s, which completely destroys replay timing accuracy.
          if (prevCount >= 0 && count === prevCount + 1) {
            const bar = rawCandles[count - 1]
            try {
              cs2.update({ time: toTime(bar.timestamp), open: bar.open, high: bar.high, low: bar.low, close: bar.close })
              indicatorsRef.current.filter(i => i.active).forEach(ind => {
                try {
                  // Volume is the only indicator that updates cleanly without history
                  if (ind.type === 'Volume' && indRef.current[ind.id]) {
                    indRef.current[ind.id].update({
                      time: toTime(bar.timestamp), value: bar.volume,
                      color: bar.close >= bar.open ? ind.color + '40' : '#D85A3040',
                    })
                  }
                  // VWAP/SMA/EMA/BB/RSI/MACD require full history — skip per-tick;
                  // they are kept up-to-date on the full setData path (seek / stop).
                } catch (_) {}
              })
            } catch (_) {}
            return
          }

          // ── Slow path: first call or seek (multiple bars) — full setData
          const filtered = rawCandles.slice(0, count)
          try {
            cs2.setData(filtered.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close })))
            indicatorsRef.current.filter(i => i.active).forEach(ind => {
              try {
                if (ind.type === 'Volume' && indRef.current[ind.id]) {
                  indRef.current[ind.id].setData(filtered.map(c => ({ time: toTime(c.timestamp), value: c.volume, color: c.close >= c.open ? ind.color + '40' : '#D85A3040' })))
                } else if (ind.type === 'VWAP' && indRef.current[ind.id]) {
                  indRef.current[ind.id].setData(calcVWAP(filtered))
                } else if (ind.type === 'SMA' && indRef.current[ind.id]) {
                  indRef.current[ind.id].setData(calcSMA(filtered, ind.period || 20))
                } else if (ind.type === 'EMA' && indRef.current[ind.id]) {
                  indRef.current[ind.id].setData(calcEMA(filtered, ind.period || 20))
                } else if (ind.type === 'BB' && indRef.current[`${ind.id}_upper`]) {
                  const bb = calcBollinger(filtered, ind.period ?? 20, ind.mult ?? 2)
                  indRef.current[`${ind.id}_upper`].setData(bb.upper)
                  indRef.current[`${ind.id}_mid`].setData(bb.mid)
                  indRef.current[`${ind.id}_lower`].setData(bb.lower)
                } else if (ind.type === 'RSI' && indRef.current[ind.id] && filtered.length >= (ind.period || 14) + 1) {
                  const ob = ind.obLevel ?? 70, os = ind.osLevel ?? 30
                  indRef.current[ind.id].setData(calcRSI(filtered, ind.period || 14).map(pt => ({
                    ...pt, color: pt.value >= ob ? (ind.obColor ?? '#ef4444') : pt.value <= os ? (ind.osColor ?? '#22c55e') : ind.color,
                  })))
                } else if (ind.type === 'MACD' && indRef.current[`${ind.id}_macd`] && filtered.length >= (ind.slow || 26)) {
                  const m = calcMACD(filtered, ind.fast || 12, ind.slow || 26, ind.signal || 9)
                  indRef.current[`${ind.id}_macd`].setData(m.macd)
                  indRef.current[`${ind.id}_sig`].setData(m.signal)
                  indRef.current[`${ind.id}_hist`].setData(m.histogram.map(bar => ({ ...bar, color: bar.value >= 0 ? '#1D9E7580' : '#D85A3080' })))
                }
              } catch (_) {}
            })
          } catch (_) {}
        })
      }
    } catch (err) {
      console.error('[ChartPane] indicator error:', err)
    }
  }, [candlesQuery.data, indicators]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Drawing helpers ──────────────────────────────────────────────────────
  function removeDrawing(id: string) {
    const els = svgElsRef.current.get(id)
    if (els) { els.forEach(el => el.remove()); svgElsRef.current.delete(id) }
    drawingsRef.current = drawingsRef.current.filter(d => d.id !== id)
    syncPriceLines()
    deleteMutationRef.current.mutate(id)
    setSelectedDrawingId(null)
    setContextMenu(null)
  }

  function updateDrawingProp(id: string, patch: Partial<Drawing>) {
    drawingsRef.current = drawingsRef.current.map(d => d.id === id ? { ...d, ...patch } : d)
    syncPriceLines()
    const updated = drawingsRef.current.find(d => d.id === id)
    if (updated) upsertMutationRef.current.mutate(updated)
    setContextMenu(prev => prev ? { ...prev, drawing: { ...prev.drawing, ...patch } } : null)
  }

  function handleContextMenu(e: React.MouseEvent<HTMLDivElement>) {
    e.preventDefault()
    if (!chartRef.current || !candleSeriesRef.current) return
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top
    const w = rect.width, h = rect.height
    const ts = chartRef.current.timeScale()
    const ps = candleSeriesRef.current

    for (const d of [...drawingsRef.current].reverse()) {
      let hit = false
      if (d.type === 'hline') {
        const y = ps.priceToCoordinate(d.price1 ?? 0)
        if (y !== null && Math.abs(cy - y) <= 6) hit = true
      } else if (d.type === 'segment' || d.type === 'ray') {
        const y1 = ps.priceToCoordinate(d.price1 ?? 0)
        const y2 = ps.priceToCoordinate(d.price2 ?? 0)
        const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
        const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
        if (y1 !== null && y2 !== null && x1 !== null && x2 !== null) {
          let ex2 = x2, ey2 = y2
          if (d.type === 'ray') {
            const fwd = lineBoxIntersect(x1 as number, y1 as number, x2 as number, y2 as number, w, h)
            if (fwd) { ex2 = fwd[0] as typeof x1; ey2 = fwd[1] as typeof y1 }
          }
          if (pointToSegmentDist(cx, cy, x1 as number, y1 as number, ex2 as number, ey2 as number) <= 6) hit = true
        }
      } else {
        const y1 = ps.priceToCoordinate(d.price1 ?? 0)
        const y2 = ps.priceToCoordinate(d.price2 ?? 0)
        const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
        const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
        if (y1 !== null && y2 !== null && x1 !== null && x2 !== null) {
          const rx = Math.min(x1 as number, x2 as number), ry = Math.min(y1 as number, y2 as number)
          const rw = Math.abs((x2 as number) - (x1 as number)), rh = Math.abs((y2 as number) - (y1 as number))
          if (cx >= rx - 4 && cx <= rx + rw + 4 && cy >= ry - 4 && cy <= ry + rh + 4) hit = true
        }
      }
      if (hit) {
        setSelectedDrawingId(d.id)
        setContextMenu({ x: e.clientX, y: e.clientY, drawing: d })
        return
      }
    }
    setSelectedDrawingId(null)
    setContextMenu(null)
  }

  return (
    <div className={styles.pane}>
      <div className={styles.toolbar}>
        {/* Symbol */}
        <span className={styles.symbolTag}>{symbol}</span>

        {/* Frequency buttons */}
        <div className={styles.freqRow}>
          {FREQUENCIES.map(f => (
            <button
              key={f}
              className={`${styles.freqBtn} ${frequency === f ? styles.freqBtnActive : ''}`}
              onClick={() => setFrequency(f)}
            >
              {f}
            </button>
          ))}
          {candlesQuery.isLoading && <span className={styles.loadingDot}>·</span>}
        </div>

        {/* Date navigation */}
        <div className={styles.dateNav}>
          <button className={styles.dateNavBtn} onClick={() => setDate(prevWeekday(effectiveDate))} title="Previous trading day">‹</button>
          <input
            type="date"
            className={styles.dateInput}
            value={effectiveDate}
            max={todayStr}
            onChange={e => e.target.value && setDate(e.target.value)}
          />
          <button
            className={styles.dateNavBtn}
            onClick={() => setDate(nextWeekday(effectiveDate, todayStr))}
            disabled={effectiveDate >= todayStr}
            title="Next trading day"
          >›</button>
          {effectiveDate < todayStr && (
            <button className={styles.todayBtn} onClick={() => setDate(todayStr)}>Today</button>
          )}
          {controlledDate !== undefined && (
            <svg width="13" height="10" viewBox="0 0 13 10" fill="none" stroke="var(--text-tertiary)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" title="Date synced with main chart" style={{ flexShrink: 0 }}>
              <path d="M4.5 5h4"/>
              <path d="M2 3.5A2 2 0 0 1 4 1.5h1.5a2 2 0 0 1 0 4H4A2 2 0 0 1 2 3.5z"/>
              <path d="M7.5 4.5h1.5a2 2 0 0 1 0 4H7.5A2 2 0 0 1 7 5"/>
            </svg>
          )}
        </div>

        {/* Indicator chips + Studies + toggles */}
        <div className={styles.indRow}>
          {indicators.filter(i => i.active).map(ind => (
            <span
              key={ind.id}
              className={styles.chip}
              style={{ borderColor: ind.color, color: ind.color }}
            >
              {ind.type === 'SMA' || ind.type === 'EMA'
                ? `${ind.type} ${ind.period}`
                : ind.type === 'RSI' ? `RSI ${ind.period}`
                : ind.type === 'BB' ? `BB ${ind.period}`
                : ind.type}
            </span>
          ))}

          <div className={styles.studiesWrap}>
            <button
              className={`${styles.studiesBtn} ${showIndicatorMenu ? styles.studiesBtnActive : ''}`}
              onClick={() => setShowIndicatorMenu(v => !v)}
            >
              Studies{indicators.filter(i => i.active).length > 0
                ? ` · ${indicators.filter(i => i.active).length}`
                : ''}
            </button>
            {showIndicatorMenu && <IndicatorMenu indicators={indicators} setIndicators={setIndicators} />}
            {showIndicatorMenu && (
              <div style={{ position: 'fixed', inset: 0, zIndex: 49 }} onClick={() => setShowIndicatorMenu(false)} />
            )}
          </div>

          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => setShowGaps(v => !v)}
            style={showGaps ? { background: 'var(--text-primary)', color: 'var(--bg-primary)', fontWeight: 600, borderColor: 'var(--text-primary)' } : {}}
          >Gaps</button>

          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => setShowDailySMAs(v => !v)}
            title="Overlay daily SMA 10/20/50/100/200 on intraday charts"
            style={showDailySMAs ? { background: 'var(--text-primary)', color: 'var(--bg-primary)', fontWeight: 600, borderColor: 'var(--text-primary)' } : {}}
          >D-SMA</button>

          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => setShowATRBands(v => !v)}
            title="Show candles extended ≥7× ATR(20) from 50 SMA (daily)"
            style={showATRBands ? { background: 'var(--text-primary)', color: 'var(--bg-primary)', fontWeight: 600, borderColor: 'var(--text-primary)' } : {}}
          >ATR Ext</button>

          {atrExtension !== null && frequency === 'daily' && (
            <span className={styles.chip} style={{ borderColor: Math.abs(atrExtension) >= 7 ? '#FBBF24' : 'var(--border)', color: Math.abs(atrExtension) >= 7 ? '#FBBF24' : 'var(--text-tertiary)' }}>
              {atrExtension >= 0 ? '+' : ''}{atrExtension.toFixed(2)}× ATR
            </span>
          )}
        </div>

        <button className={styles.closeBtn} onClick={onClose} title="Close split">✕</button>
      </div>

      {/* Chart area: drawing toolbar + canvas */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <DrawingToolbar activeTool={activeTool} onToolChange={setActiveTool} />
        <div
          ref={containerRef}
          className={styles.chartContainer}
          style={{ cursor: activeTool !== 'select' ? 'crosshair' : 'default' }}
          onContextMenu={handleContextMenu}
        />
      </div>

      {/* Context menu */}
      {contextMenu && (
        <div
          className={styles.ctxMenu}
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onMouseDown={e => e.stopPropagation()}
        >
          <div className={styles.ctxSection}>
            <div className={styles.ctxLabel}>Color</div>
            <div className={styles.colorRow}>
              {LINE_COLORS.map(c => (
                <button
                  key={c}
                  className={`${styles.colorSwatch} ${contextMenu.drawing.color === c ? styles.colorActive : ''}`}
                  style={{ background: c }}
                  onClick={() => updateDrawingProp(contextMenu.drawing.id, { color: c })}
                />
              ))}
            </div>
          </div>
          <div className={styles.ctxSection}>
            <div className={styles.ctxLabel}>Thickness</div>
            <div className={styles.thickRow}>
              {[1, 2, 3, 4].map(w => (
                <button
                  key={w}
                  className={`${styles.thickBtn} ${contextMenu.drawing.line_width === w ? styles.thickActive : ''}`}
                  onClick={() => updateDrawingProp(contextMenu.drawing.id, { line_width: w })}
                >
                  <div style={{ height: w + 1, background: 'currentColor', borderRadius: 1 }} />
                </button>
              ))}
            </div>
          </div>
          {contextMenu.drawing.type === 'ray' && (
            <div className={styles.ctxSection}>
              <label className={styles.ctxCheckRow}>
                <input
                  type="checkbox"
                  checked={contextMenu.drawing.extend_left}
                  onChange={e => updateDrawingProp(contextMenu.drawing.id, { extend_left: e.target.checked })}
                />
                Extend left
              </label>
            </div>
          )}
          <div className={styles.ctxDivider} />
          <button
            className={styles.ctxDelete}
            onClick={() => removeDrawing(contextMenu.drawing.id)}
          >
            Delete
          </button>
        </div>
      )}
      {contextMenu && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 99 }}
          onClick={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}
