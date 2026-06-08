import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  createChart, CrosshairMode, IChartApi, ISeriesApi, Time,
} from 'lightweight-charts'
import { subDays, addDays, format, isWeekend, parseISO } from 'date-fns'
import { useAppStore } from '../../store/appStore'
import { getResearchCandles, getResearchDrawings, upsertResearchDrawing, deleteResearchDrawing, getResearchEarnings, getAlerts } from '../../services/api'
import { calcSMA, calcVWAP, calcBollinger, calcRSI, calcEMA, calcMACD, MinimalCandle, toTime } from '../../utils/chartMath'
import { useLiveCandle } from '../../hooks/useLiveCandle'
import DrawingToolbar, { DrawingTool } from './DrawingToolbar'
import IndicatorMenu, { IndicatorConfig, DEFAULT_INDICATORS } from './IndicatorMenu'
import ChartPane from './ChartPane'
import StatsTable from './StatsTable'
import styles from './ResearchChart.module.css'
import { GapZone, computeGapZones, drawGapZones } from '../../utils/gapZones'

interface Drawing {
  id: string
  type: 'hline' | 'segment' | 'ray' | 'rect' | 'text' | 'measure' | 'position_long' | 'position_short' | 'fibonacci'
  price1: number | null
  price2: number | null
  time1: number | null
  time2: number | null
  color: string
  line_width: number
  extend_left: boolean
  extend_right: boolean
  text: string | null
}

interface Props {
  symbol: string | null
  onSymbolChange?: (symbol: string) => void
}

type Frequency = '1s' | '5s' | '15s' | '30s' | '1min' | '5min' | '15min' | '1H' | '4H' | 'daily' | 'weekly'

const FREQUENCIES: Frequency[] = ['1s', '5s', '15s', '30s', '1min', '5min', '15min', '1H', '4H', 'daily', 'weekly']
const LINE_COLORS = ['#D85A30', '#1D9E75', '#7F77DD', '#378ADD', '#BA7517', '#E8C84C', '#E84C8B', '#aaaaaa']

function prevWeekday(dateStr: string): string {
  let d = parseISO(dateStr)
  do { d = subDays(d, 1) } while (isWeekend(d))
  return format(d, 'yyyy-MM-dd')
}

function nextWeekday(dateStr: string, todayStr: string): string {
  let d = parseISO(dateStr)
  do { d = addDays(d, 1) } while (isWeekend(d))
  const next = format(d, 'yyyy-MM-dd')
  return next <= todayStr ? next : todayStr
}

function getDateRange(freq: Frequency, chartDate: string): { from: string; to: string } {
  const todayStr = format(new Date(), 'yyyy-MM-dd')
  const isHistorical = chartDate < todayStr

  if (isHistorical) {
    const d = parseISO(chartDate)
    const to = format(addDays(d, 1), 'yyyy-MM-dd')
    let from: Date
    switch (freq) {
      case '1s':
      case '5s':
      case '15s':
      case '30s':
      case '1min':
      case '5min':
      case '15min': from = d; break                  // just that single day
      case '1H':    from = subDays(d, 14); break
      case '4H':    from = subDays(d, 120); break
      case 'daily': from = subDays(d, 365 * 5); break
      case 'weekly':from = subDays(d, 365 * 10); break
      default:      from = d
    }
    return { from: format(from, 'yyyy-MM-dd'), to }
  }

  // Live (today) path
  const to = new Date()
  let from: Date
  switch (freq) {
    case '1s':    from = subDays(to, 1); break   // ~23 400 bars/day — keep to 1 day initial
    case '5s':    from = subDays(to, 1); break   // ~4 700 bars/day — keep to 1 day initial
    case '15s':   from = subDays(to, 1); break
    case '30s':   from = subDays(to, 2); break
    case '1min':  from = subDays(to, 3); break
    case '5min':  from = subDays(to, 5); break
    case '15min': from = subDays(to, 10); break
    case '1H':    from = subDays(to, 60); break
    case '4H':    from = subDays(to, 120); break
    case 'daily': from = subDays(to, 365 * 5); break
    case 'weekly':from = subDays(to, 365 * 10); break
    default:      from = subDays(to, 5)
  }
  // For sub-minute frequencies, `from` must not land on a weekend — roll back to Friday
  if (freq === '1s' || freq === '5s' || freq === '15s' || freq === '30s') {
    const day = from.getDay()
    if (day === 0) from = subDays(from, 2)       // Sunday → Friday
    else if (day === 6) from = subDays(from, 1)  // Saturday → Friday
  }
  return { from: format(from, 'yyyy-MM-dd'), to: format(to, 'yyyy-MM-dd') }
}

function lineBoxIntersect(
  x1: number, y1: number, x2: number, y2: number,
  w: number, h: number,
): [number, number] | null {
  const dx = x2 - x1
  const dy = y2 - y1
  if (dx === 0 && dy === 0) return null
  const candidates: [number, number][] = []
  const ts = [
    dx !== 0 ? (0 - x1) / dx : Infinity,
    dx !== 0 ? (w - x1) / dx : Infinity,
    dy !== 0 ? (0 - y1) / dy : Infinity,
    dy !== 0 ? (h - y1) / dy : Infinity,
  ]
  for (const t of ts) {
    if (t <= 0) continue
    const ix = x1 + t * dx
    const iy = y1 + t * dy
    if (ix >= -1 && ix <= w + 1 && iy >= -1 && iy <= h + 1) {
      candidates.push([ix, iy])
    }
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => {
    const da = (a[0] - x1) ** 2 + (a[1] - y1) ** 2
    const db = (b[0] - x1) ** 2 + (b[1] - y1) ** 2
    return da - db
  })
  return candidates[0]
}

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

// Apply scale margins to price scales based on active overlays
function applyScaleMargins(chart: IChartApi, numLower: number) {
  if (numLower === 0) {
    chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.05, bottom: 0 } })
    return
  }
  chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.05, bottom: 0.15 * numLower } })
  // Each lower indicator gets attached to its own scale ID which will be manually positioned.
}

// ── Replay helpers ────────────────────────────────────────────────────────────

/** Duration of each display bucket during replay (1-minute candles) */
const REPLAY_BUCKET_MS = 60_000

/** One pre-computed frame per 1-second bar. Created once; read-only during playback. */
interface ReplayFrame {
  /** Forming candle state at this exact second (same time key until minute rolls) */
  candle: { time: Time; open: number; high: number; low: number; close: number }
  /** Indicator series updates to apply — only populated on minute-boundary frames */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  indUpdates: Array<{ key: string; pt: any }>
  /** Real Unix-ms timestamp of this 1s bar (for pane sync + time display) */
  realTs: number
}

/**
 * Pre-compute every replay frame from 1-second source bars.
 * O(n) once at replay start; each tick is then O(1) with zero math.
 */
function buildFrames(
  secondBars: MinimalCandle[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  lookups: Record<string, Map<Time, any>>,
  activeIndIds: Array<{ id: string; type: string }>,
): ReplayFrame[] {
  if (!secondBars.length) return []

  const frames: ReplayFrame[] = []
  const s0    = secondBars[0]
  const s0ts  = new Date(s0.timestamp).getTime()
  let minuteMs = Math.floor(s0ts / REPLAY_BUCKET_MS) * REPLAY_BUCKET_MS
  let fOpen = s0.open, fHigh = s0.high, fLow = s0.low, fClose = s0.close

  for (let i = 0; i < secondBars.length; i++) {
    const sec   = secondBars[i]
    const secTs = new Date(sec.timestamp).getTime()
    const secMinMs = Math.floor(secTs / REPLAY_BUCKET_MS) * REPLAY_BUCKET_MS
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const indUpdates: Array<{ key: string; pt: any }> = []

    if (i > 0 && secMinMs !== minuteMs) {
      // ── Minute rolled — collect indicator points for the completed minute ──
      const t = (minuteMs / 1000) as Time
      activeIndIds.forEach(({ id, type }) => {
        if (type === 'BB') {
          const u = lookups[`${id}_upper`]?.get(t)
          const m = lookups[`${id}_mid`]?.get(t)
          const l = lookups[`${id}_lower`]?.get(t)
          if (u) indUpdates.push({ key: `${id}_upper`, pt: u })
          if (m) indUpdates.push({ key: `${id}_mid`,   pt: m })
          if (l) indUpdates.push({ key: `${id}_lower`, pt: l })
        } else if (type === 'MACD') {
          const mp = lookups[`${id}_macd`]?.get(t)
          const sp = lookups[`${id}_sig`]?.get(t)
          const hp = lookups[`${id}_hist`]?.get(t)
          if (mp) indUpdates.push({ key: `${id}_macd`, pt: mp })
          if (sp) indUpdates.push({ key: `${id}_sig`,  pt: sp })
          if (hp) indUpdates.push({ key: `${id}_hist`, pt: hp })
        } else {
          const pt = lookups[id]?.get(t)
          if (pt) indUpdates.push({ key: id, pt })
        }
      })
      // Reset forming bar for the new minute
      minuteMs = secMinMs
      fOpen = sec.open; fHigh = sec.high; fLow = sec.low
    } else if (i > 0) {
      if (sec.high > fHigh) fHigh = sec.high
      if (sec.low  < fLow)  fLow  = sec.low
    }
    fClose = sec.close

    frames.push({
      candle: { time: (minuteMs / 1000) as Time, open: fOpen, high: fHigh, low: fLow, close: fClose },
      indUpdates,
      realTs: secTs,
    })
  }

  return frames
}

/**
 * Return the UTC millisecond timestamp for a given HH:mm time in
 * America/New_York on the given date string ("yyyy-MM-dd").
 * Handles both EST (UTC-5) and EDT (UTC-4).
 */
function marketEtMs(dateStr: string, hhMm: string): number {
  const [y, mo, d] = dateStr.split('-').map(Number)
  const [h, m] = hhMm.split(':').map(Number)
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric', minute: 'numeric', hour12: false,
  })
  // Try UTC offset +4 (EDT) and +5 (EST)
  for (const utcH of [h + 4, h + 5]) {
    const ms = Date.UTC(y, mo - 1, d, utcH, m, 0)
    const parts = fmt.formatToParts(new Date(ms))
    const ph = +(parts.find(p => p.type === 'hour')?.value ?? 0)
    const pm = +(parts.find(p => p.type === 'minute')?.value ?? 0)
    if (ph === h && pm === m) return ms
  }
  return Date.UTC(y, mo - 1, d, h + 4, m, 0) // fallback: EDT
}

/**
 * Aggregate an array of 1-second bars into N-second/minute buckets.
 * Used to pre-build 1-min bars from the 1s replay feed so indicators
 * can be pre-computed at the display resolution.
 */
function buildReplayBuckets(secondBars: MinimalCandle[], bucketMs: number): MinimalCandle[] {
  const groups = new Map<number, MinimalCandle[]>()
  for (const b of secondBars) {
    const bkt = Math.floor(new Date(b.timestamp).getTime() / bucketMs) * bucketMs
    const arr = groups.get(bkt)
    if (arr) arr.push(b)
    else groups.set(bkt, [b])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([bkt, bars]) => ({
      timestamp: new Date(bkt).toISOString(),
      open:   bars[0].open,
      high:   Math.max(...bars.map(b => b.high)),
      low:    Math.min(...bars.map(b => b.low)),
      close:  bars[bars.length - 1].close,
      volume: bars.reduce((s, b) => s + b.volume, 0),
    }))
}

export default function ResearchChart({ symbol, onSymbolChange }: Props) {
  const theme = useAppStore(s => s.theme)
  const queryClient = useQueryClient()

  const [frequency, setFrequency] = useState<Frequency>('daily')
  const [tickerInput, setTickerInput] = useState('')
  const [showIndicatorMenu, setShowIndicatorMenu] = useState(false)
  const [indicators, setIndicators] = useState<IndicatorConfig[]>(() => {
    try {
      const saved = localStorage.getItem('research-indicators')
      if (saved) return JSON.parse(saved)
    } catch (e) {}
    return DEFAULT_INDICATORS
  })
  
  const indicatorsRef = useRef(indicators)
  useEffect(() => { 
    indicatorsRef.current = indicators
    localStorage.setItem('research-indicators', JSON.stringify(indicators))
  }, [indicators])
  
  const [activeTool, setActiveTool] = useState<DrawingTool>('select')
  const activeToolRef = useRef<DrawingTool>('select')
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; drawing: Drawing } | null>(null)
  const [candleCtxMenu, setCandleCtxMenu] = useState<{ x: number; y: number; date: string } | null>(null)

  const chartContainerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const previewElRef = useRef<SVGElement | null>(null)
  const legendRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef<number>(0)
  const drawingsRef = useRef<Drawing[]>([])
  const svgElsRef = useRef<Map<string, SVGElement[]>>(new Map())
  const inProgressRef = useRef<{ type: DrawingTool; price1: number; time1: number } | null>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const indRef = useRef<Record<string, ISeriesApi<any>>>({})
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rsiPriceLinesRef = useRef<Record<string, any[]>>({})
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const priceLinesRef = useRef<Map<string, any>>(new Map())
  const alertLinesRef = useRef<Map<string, any>>(new Map())
  const alertsRef = useRef<any[]>([])
  const selectedDrawingIdRef = useRef<string | null>(null)
  const earningsRef = useRef<Array<{ date: string; beat: boolean | null }>>([])

  const [isFullscreen, setIsFullscreen] = useState(false)
  const [splitView, setSplitView] = useState(false)
  const [linkDates, setLinkDates] = useState(false)
  const todayStr = format(new Date(), 'yyyy-MM-dd')
  const [chartDate, setChartDate] = useState(todayStr)

  const [showReplay, setShowReplay] = useState(false)
  const [replayDate, setReplayDate] = useState(() => isWeekend(new Date()) ? prevWeekday(todayStr) : todayStr)
  const [replayStartTime, setReplayStartTime] = useState('09:30')
  // Replay engine refs — no React re-renders per tick
  const replayRef      = useRef<{
    frames: ReplayFrame[]   // pre-computed — one entry per 1s bar
    index:  number          // current frame index
    speed:  number
  } | null>(null)
  const replayRafRef   = useRef<number>(0)
  const replayTickRef  = useRef<(() => void) | null>(null)   // stored so pause→resume can restart
  const paneAdvanceRef = useRef<((ts: number) => void) | null>(null)
  // Minimal UI state — only updates on play/pause/stop, not per-frame
  const [replayUI, setReplayUI] = useState<{
    index: number; total: number; playing: boolean; speed: number
  } | null>(null)
  const replayUIRef    = useRef<typeof replayUI>(null)
  // Direct DOM refs for in-RAF progress updates (zero React renders during playback)
  const replayProgressRef    = useRef<HTMLDivElement | null>(null)
  const replayCtrRef         = useRef<HTMLSpanElement | null>(null)
  const replayTimeDisplayRef = useRef<HTMLSpanElement | null>(null)
  // Speed shown/used before replay starts
  const [preReplaySpeed, setPreReplaySpeed] = useState(1)

  const [showGaps, setShowGaps] = useState(() => localStorage.getItem('rc_showGaps') === '1')
  const showGapsRef    = useRef(false)
  const gapZonesRef    = useRef<GapZone[]>([])
  const gapElsRef      = useRef<Map<string, SVGElement[]>>(new Map())
  const lowerCountRef  = useRef(0)   // active lower-pane indicators → drives maxY for gap zones

  const [showDailySMAs, setShowDailySMAs] = useState(() => localStorage.getItem('rc_showDailySMAs') === '1')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dailySMASeriesRef = useRef<Record<string, ISeriesApi<any>>>({})

  const [showATRBands, setShowATRBands] = useState(() => localStorage.getItem('rc_showATRBands') === '1')
  const atrMarkersRef    = useRef<Time[]>([])
  const [atrExtension, setATRExtension] = useState<number | null>(null)

  // Intraday scroll-back lazy loading
  const [extraEarlyCandles, setExtraEarlyCandles] = useState<MinimalCandle[]>([])
  const isLoadingMoreRef   = useRef(false)
  const loadedFromRef      = useRef<string | null>(null)
  const hasMoreHistoryRef  = useRef(true)
  const frequencyRef       = useRef(frequency)
  const symbolRef          = useRef(symbol)
  const preserveRangeRef   = useRef<{ from: Time; to: Time } | null>(null)
  const scrollToRightRef   = useRef(true)   // scroll to newest bar on next data render

  useEffect(() => { frequencyRef.current = frequency }, [frequency])
  useEffect(() => { if (symbol) symbolRef.current = symbol }, [symbol])

  // Reset scroll-back state whenever the base query parameters change
  useEffect(() => {
    setExtraEarlyCandles([])
    hasMoreHistoryRef.current = true
    isLoadingMoreRef.current  = false
    loadedFromRef.current     = null
    scrollToRightRef.current  = true   // new data set → scroll right on render
  }, [symbol, frequency, chartDate]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { activeToolRef.current = activeTool }, [activeTool])
  useEffect(() => { selectedDrawingIdRef.current = selectedDrawingId }, [selectedDrawingId])

  useEffect(() => {
    inProgressRef.current = null
    if (previewElRef.current) previewElRef.current.style.display = 'none'
  }, [activeTool])

  const { from, to } = getDateRange(frequency, chartDate)

  const candlesQuery = useQuery({
    queryKey: ['research-candles', symbol, frequency, chartDate],
    queryFn: () => getResearchCandles(symbol!, frequency, from, to),
    enabled: !!symbol,
    staleTime: 60_000,
  })

  // Record the initial 'from' boundary once fresh candles arrive (used by loadMoreHistory)
  useEffect(() => {
    if (candlesQuery.data && !loadedFromRef.current) {
      loadedFromRef.current = from
    }
  }, [candlesQuery.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const drawingsQuery = useQuery({
    queryKey: ['research-drawings', symbol],
    queryFn: () => getResearchDrawings(symbol!),
    enabled: !!symbol,
  })

  const earningsQuery = useQuery({
    queryKey: ['research-earnings', symbol],
    queryFn: () => getResearchEarnings(symbol!),
    enabled: !!symbol,
    staleTime: 24 * 60 * 60 * 1000,
  })

  // Active price alerts for this symbol → horizontal lines on the chart.
  // Refetches so the dynamic (indicator) levels follow the evaluator's updates.
  const alertsQuery = useQuery({
    queryKey: ['alerts'],
    queryFn: getAlerts,
    refetchInterval: 30_000,
  })

  // Fetch 1-second bars for replay — these drive the intracandle animation
  const replayQuery = useQuery({
    queryKey: ['replay-candles', symbol, replayDate],
    queryFn: () => getResearchCandles(
      symbol!,
      '1s',
      replayDate,
      format(addDays(parseISO(replayDate), 1), 'yyyy-MM-dd'),
    ),
    enabled: !!symbol && showReplay && !!replayDate,
    staleTime: Infinity,
  })

  const gapCandlesQuery = useQuery({
    queryKey: ['gap-candles', symbol],
    queryFn: () => getResearchCandles(
      symbol!,
      'daily',
      format(subDays(new Date(), 365 * 3), 'yyyy-MM-dd'),
      format(new Date(), 'yyyy-MM-dd'),
    ),
    enabled: !!symbol && (showGaps || showDailySMAs),
    staleTime: 60_000,
  })

  useEffect(() => {
    showGapsRef.current = showGaps
    localStorage.setItem('rc_showGaps', showGaps ? '1' : '0')
  }, [showGaps])

  useEffect(() => {
    localStorage.setItem('rc_showDailySMAs', showDailySMAs ? '1' : '0')
  }, [showDailySMAs])

  useEffect(() => {
    localStorage.setItem('rc_showATRBands', showATRBands ? '1' : '0')
  }, [showATRBands])

  useEffect(() => {
    if (!gapCandlesQuery.data?.candles?.length) { gapZonesRef.current = []; return }
    gapZonesRef.current = computeGapZones(gapCandlesQuery.data.candles)
  }, [gapCandlesQuery.data])

  // ── Daily SMA overlay (shows higher-timeframe SMAs on intraday charts) ────────
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return

    // Always clear previous series first
    Object.keys(dailySMASeriesRef.current).forEach(key => {
      try { chart.removeSeries(dailySMASeriesRef.current[key]) } catch (_) {}
      delete dailySMASeriesRef.current[key]
    })

    const isIntraday = frequency !== 'daily' && frequency !== 'weekly'
    const dailyCandles: MinimalCandle[] | undefined = gapCandlesQuery.data?.candles
    const intradayCandles: MinimalCandle[] | undefined = candlesQuery.data?.candles

    if (!showDailySMAs || !isIntraday || !dailyCandles?.length || !intradayCandles?.length) return

    // Build ET date string from any ISO timestamp
    const toETDate = (ts: string): string => {
      const d = new Date(ts)
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric', month: '2-digit', day: '2-digit',
      })
      const p = Object.fromEntries(fmt.formatToParts(d).map(pp => [pp.type, pp.value]))
      return `${p.year}-${p.month}-${p.day}`
    }

    // Rolling SMA map: date-string → value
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

    // For each intraday candle, find the SMA value from the most recent daily bar on or before that date
    const buildLineData = (smaMap: Map<string, number>): Array<{ time: Time; value: number }> => {
      const sortedDates = [...smaMap.keys()].sort()
      const result: Array<{ time: Time; value: number }> = []
      let lastValue: number | null = null
      for (const candle of intradayCandles) {
        const etDate = toETDate(candle.timestamp)
        let value = smaMap.get(etDate)
        if (value === undefined) {
          // floor-lookup: most recent daily bar before this date
          const prev = sortedDates.findLast(d => d <= etDate)
          value = prev ? smaMap.get(prev) : undefined
        }
        if (value !== undefined) {
          result.push({ time: toTime(candle.timestamp), value })
          lastValue = value
        } else if (lastValue !== null) {
          result.push({ time: toTime(candle.timestamp), value: lastValue })
        }
      }
      return result
    }

    const SMA_CONFIGS = [
      { period: 10,  color: '#f59e0b' },
      { period: 20,  color: '#3b82f6' },
      { period: 50,  color: '#f87171' },
      { period: 100, color: '#1D9E75' },
      { period: 200, color: '#D85A30' },
    ]

    SMA_CONFIGS.forEach(({ period, color }) => {
      const smaMap = buildSMAMap(period)
      if (!smaMap.size) return
      const lineData = buildLineData(smaMap)
      if (!lineData.length) return
      const series = chart.addLineSeries({
        color,
        lineWidth: 1,
        lineStyle: 2,  // dashed — visually distinct from intraday SMAs
        priceLineVisible: false,
        lastValueVisible: true,
        title: `D${period}`,
        autoscaleInfoProvider: () => null,  // don't affect auto-zoom
      })
      series.setData(lineData)
      dailySMASeriesRef.current[`d${period}`] = series
    })
  }, [showDailySMAs, frequency, gapCandlesQuery.data, candlesQuery.data]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── ATR extension from 50 SMA (daily only) ───────────────────────────────────
  useEffect(() => {
    const candles: MinimalCandle[] = candlesQuery.data?.candles ?? []
    const isDaily = frequency === 'daily'

    if (!showATRBands || !isDaily || candles.length < 50) {
      // need at least 50 bars for SMA50
      atrMarkersRef.current = []
      setATRExtension(null)
      refreshMarkers()
      return
    }

    const SMA_P = 50, ATR_P = 20
    const toETDate = (ts: string): string => {
      const d = new Date(ts)
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric', month: '2-digit', day: '2-digit',
      })
      const p = Object.fromEntries(fmt.formatToParts(d).map(pp => [pp.type, pp.value]))
      return `${p.year}-${p.month}-${p.day}`
    }

    // Rolling SMA50
    const sma50: number[] = new Array(candles.length).fill(0)
    let smaSum = candles.slice(0, SMA_P).reduce((s, c) => s + c.close, 0)
    sma50[SMA_P - 1] = smaSum / SMA_P
    for (let i = SMA_P; i < candles.length; i++) {
      smaSum = smaSum - candles[i - SMA_P].close + candles[i].close
      sma50[i] = smaSum / SMA_P
    }

    // Simple 14-day mean of (High - Low) — matches "ATR% multiple from MA" retail indicators
    const atr14: number[] = new Array(candles.length).fill(0)
    let hlSum = candles.slice(0, ATR_P).reduce((s, c) => s + (c.high - c.low), 0)
    atr14[ATR_P - 1] = hlSum / ATR_P
    for (let i = ATR_P; i < candles.length; i++) {
      hlSum = hlSum - (candles[i - ATR_P].high - candles[i - ATR_P].low) + (candles[i].high - candles[i].low)
      atr14[i] = hlSum / ATR_P
    }

    const THRESHOLD = 7
    const extMarkers: Time[] = []
    let currentExt: number | null = null

    const startIdx = SMA_P - 1  // both atr14 and sma50 are valid from SMA_P-1 onward
    for (let i = startIdx; i < candles.length; i++) {
      if (atr14[i] === 0) continue
      const dist = (candles[i].close - sma50[i]) / atr14[i]
      if (Math.abs(dist) >= THRESHOLD) {
        extMarkers.push(toETDate(candles[i].timestamp) as unknown as Time)
      }
      if (i === candles.length - 1) currentExt = dist
    }

    atrMarkersRef.current = extMarkers
    setATRExtension(currentExt)
    refreshMarkers()
  }, [candlesQuery.data, showATRBands, frequency]) // eslint-disable-line react-hooks/exhaustive-deps

  const upsertMutation = useMutation({
    mutationFn: (data: Partial<Drawing>) => upsertResearchDrawing(symbol!, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['research-drawings', symbol] }),
  })
  const upsertMutationRef = useRef(upsertMutation)
  useEffect(() => { upsertMutationRef.current = upsertMutation })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteResearchDrawing(symbol!, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['research-drawings', symbol] }),
  })
  const deleteMutationRef = useRef(deleteMutation)
  useEffect(() => { deleteMutationRef.current = deleteMutation })

  // Merged candle set: fresh query data + any older bars loaded via scroll-back
  const mergedCandles = useMemo<MinimalCandle[]>(() => {
    const fresh = candlesQuery.data?.candles ?? []
    if (extraEarlyCandles.length === 0) return fresh
    const combined = [...extraEarlyCandles, ...fresh]
    const seen = new Set<string>()
    return combined
      .filter(c => { if (seen.has(c.timestamp)) return false; seen.add(c.timestamp); return true })
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  }, [candlesQuery.data, extraEarlyCandles])

  // Fetch an older chunk of intraday bars and prepend it to the chart
  async function loadMoreHistory() {
    if (!symbolRef.current || !loadedFromRef.current) return
    if (isLoadingMoreRef.current || !hasMoreHistoryRef.current) return

    const sym  = symbolRef.current
    const freq = frequencyRef.current
    if (freq === 'daily' || freq === 'weekly') return
    isLoadingMoreRef.current = true

    const stepDays: Record<string, number> = {
      '1s': 1, '5s': 1, '15s': 1, '30s': 1,
      '1min': 5, '5min': 10, '15min': 20, '1H': 60, '4H': 90,
    }
    const step    = stepDays[freq] ?? 10
    const newFrom = format(subDays(parseISO(loadedFromRef.current), step), 'yyyy-MM-dd')
    const newTo   = loadedFromRef.current

    try {
      const data       = await getResearchCandles(sym, freq, newFrom, newTo)
      const newCandles: MinimalCandle[] = data?.candles ?? []

      if (newCandles.length === 0) {
        hasMoreHistoryRef.current = false
        return
      }

      loadedFromRef.current = newFrom

      // Snapshot the visible time range before React re-renders with more bars
      const vr = chartRef.current?.timeScale().getVisibleRange()
      if (vr) preserveRangeRef.current = vr

      setExtraEarlyCandles(prev => {
        const combined = [...newCandles, ...prev]
        const seen = new Set<string>()
        return combined
          .filter(c => !seen.has(c.timestamp) && (seen.add(c.timestamp), true))
          .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      })
    } catch (err) {
      console.error('[ResearchChart] loadMoreHistory error:', err)
    } finally {
      isLoadingMoreRef.current = false
    }
  }

  // Sync drawingsRef hlines → LWC native price lines (span full chart + label on axis)
  const syncPriceLines = useCallback(() => {
    const cs = candleSeriesRef.current
    if (!cs) return
    const hlines = drawingsRef.current.filter(d => d.type === 'hline')
    const activeIds = new Set(hlines.map(d => d.id))

    // Remove stale
    priceLinesRef.current.forEach((pl, id) => {
      if (!activeIds.has(id)) {
        try { cs.removePriceLine(pl) } catch (_) {}
        priceLinesRef.current.delete(id)
      }
    })

    // Add / update
    hlines.forEach(d => {
      if (priceLinesRef.current.has(d.id)) {
        try {
          priceLinesRef.current.get(d.id).applyOptions({
            price: d.price1 ?? 0,
            color: d.color,
            lineWidth: d.line_width,
          })
        } catch (_) {}
      } else {
        try {
          const pl = cs.createPriceLine({
            price: d.price1 ?? 0,
            color: d.color,
            lineWidth: d.line_width as 1 | 2 | 3 | 4,
            lineStyle: 0,
            axisLabelVisible: true,
            title: '',
          })
          priceLinesRef.current.set(d.id, pl)
        } catch (_) {}
      }
    })
  }, []) // stable — only reads refs

  useEffect(() => {
    if (drawingsQuery.data) {
      drawingsRef.current = drawingsQuery.data
      syncPriceLines()
    }
  }, [drawingsQuery.data, syncPriceLines])

  // Draw active alerts for the displayed symbol as native price lines: single = its level;
  // sequence = the CURRENT stage's level; AND = a line per stage. Reads from refs so it can be
  // called both on alert updates AND after the candle data renders on a freshly-rebuilt series
  // (symbol change). Self-heals stale line refs left over from a destroyed series.
  const syncAlertLines = useCallback(() => {
    const cs = candleSeriesRef.current
    if (!cs) return
    const sym = (symbolRef.current ?? '').toUpperCase()

    const specs: { key: string; price: number; title: string }[] = []
    // A gap condition draws its band (top + bottom lines); others draw one level line.
    const pushCond = (c: any, key: string, label: string) => {
      if (c == null) return
      if (c.target_type === 'gap') {
        if (c.gap_top != null)    specs.push({ key: `${key}:gt`, price: c.gap_top,    title: `⏰ ${label} top` })
        if (c.gap_bottom != null) specs.push({ key: `${key}:gb`, price: c.gap_bottom, title: `⏰ ${label} btm` })
        return
      }
      const lvl = c.target_type === 'indicator' ? c.last_level : c.threshold
      if (lvl != null) specs.push({ key, price: lvl, title: `⏰ ${label}` })
    }

    for (const a of (alertsRef.current ?? []) as any[]) {
      if (!a.active || String(a.symbol).toUpperCase() !== sym) continue
      if (!a.combine) {
        pushCond(a, a.id, a.label)
      } else if (a.combine === 'and') {
        (a.stages ?? []).forEach((s: any, i: number) => pushCond(s, `${a.id}:${i}`, s.label))
      } else { // sequence → only the stage currently being watched
        const s = (a.stages ?? [])[a.current_stage]
        if (s) pushCond(s, `${a.id}:${a.current_stage}`, s.label)
      }
    }
    const activeKeys = new Set(specs.map(s => s.key))

    alertLinesRef.current.forEach((pl, key) => {
      if (!activeKeys.has(key)) {
        try { cs.removePriceLine(pl) } catch (_) {}
        alertLinesRef.current.delete(key)
      }
    })

    specs.forEach(spec => {
      const existing = alertLinesRef.current.get(spec.key)
      if (existing) {
        try { existing.applyOptions({ price: spec.price, title: spec.title }); return } catch (_) {
          // stale line from a destroyed series → drop it and recreate below
          try { cs.removePriceLine(existing) } catch (_) {}
          alertLinesRef.current.delete(spec.key)
        }
      }
      try {
        alertLinesRef.current.set(spec.key, cs.createPriceLine({
          price: spec.price, color: '#E0A800', lineWidth: 1, lineStyle: 2,
          axisLabelVisible: true, title: spec.title,
        }))
      } catch (_) {}
    })
  }, [])

  useEffect(() => {
    alertsRef.current = alertsQuery.data ?? []
    syncAlertLines()
  }, [alertsQuery.data, syncAlertLines])

  // Update earnings ref and re-apply markers whenever earnings load
  useEffect(() => {
    if (earningsQuery.data?.earnings) {
      earningsRef.current = earningsQuery.data.earnings
      refreshMarkers()
    }
  }, [earningsQuery.data]) // eslint-disable-line react-hooks/exhaustive-deps

  function refreshMarkers() {
    const cs = candleSeriesRef.current
    if (!cs) return
    const earningsMarkers = earningsRef.current
      .filter(e => e.date)
      .map(e => ({
        time: e.date as Time,
        position: 'belowBar' as const,
        color: e.beat === true ? '#1D9E75' : e.beat === false ? '#D85A30' : '#9ca3af',
        shape: 'arrowUp' as const,
        text: 'E',
        size: 1,
      }))
    const atrCircles = atrMarkersRef.current.map(t => ({
      time: t,
      position: 'aboveBar' as const,
      color: '#FBBF24',
      shape: 'circle' as const,
      text: '',
      size: 1,
    }))
    const all = [...earningsMarkers, ...atrCircles]
      .sort((a, b) => String(a.time).localeCompare(String(b.time)))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(cs as any).setMarkers(all)
  }

  const isDark = useCallback(() => {
    if (theme === 'dark') return true
    if (theme === 'light') return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }, [theme])

  // Create chart (recreate on symbol change)
  useEffect(() => {
    if (!chartContainerRef.current || !symbol) return

    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    if (chartRef.current) { chartRef.current.remove(); chartRef.current = null }
    svgElsRef.current.forEach(els => els.forEach(el => el.remove()))
    svgElsRef.current.clear()
    indRef.current = {}
    rsiPriceLinesRef.current = {}
    dailySMASeriesRef.current = {}
    earningsRef.current = []   // clear stale markers from previous symbol
    priceLinesRef.current = new Map()

    const dark = isDark()
    const chart = createChart(chartContainerRef.current, {
      width: chartContainerRef.current.clientWidth,
      height: chartContainerRef.current.clientHeight || 650,
      layout: {
        background: { color: dark ? '#0f0f0f' : '#ffffff' },
        textColor: dark ? '#9ca3af' : '#374151',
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

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#1D9E75', downColor: '#D85A30',
      borderUpColor: '#1D9E75', borderDownColor: '#D85A30',
      wickUpColor: '#1D9E75', wickDownColor: '#D85A30',
    })

    chartRef.current = chart
    candleSeriesRef.current = candleSeries

    // Scroll-back: load older bars when user pans to the left edge of loaded data
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range) return
      const freq = frequencyRef.current
      if (freq === 'daily' || freq === 'weekly') return
      if (isLoadingMoreRef.current || !hasMoreHistoryRef.current) return
      if (range.from > 30) return  // not near the left edge yet
      loadMoreHistory()
    })

    chart.subscribeClick((param) => {
      const tool = activeToolRef.current
      if (tool === 'select' || !param.point) return
      // param.time is null in empty future/past space — fall back to coordinateToTime
      // so drawings can be anchored beyond the last candle
      const rawTime = (param.time as number | undefined)
        ?? (chart.timeScale().coordinateToTime(param.point.x) as number | null)
      if (!rawTime) return
      const price = candleSeries.coordinateToPrice(param.point.y)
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
            const stopPrice = type === 'position_long' ? price1 - (price - price1) : price1 + (price1 - price)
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

    chart.subscribeCrosshairMove((param) => {
      if (legendRef.current) {
        if (!param.time || param.point === undefined || param.point.x < 0 || param.point.y < 0) {
          legendRef.current.style.display = 'none'
        } else {
          legendRef.current.style.display = 'flex'
          const data = param.seriesData.get(candleSeries) as any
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
                const v = param.seriesData.get(indRef.current[ind.id]) as any
                if (v !== undefined && v.value) html += `<span style="color:${ind.color}">Vol: ${(v.value || v).toLocaleString()}</span>`
             } else if (ind.type === 'MACD' && indRef.current[`${ind.id}_macd`]) {
                const m = param.seriesData.get(indRef.current[`${ind.id}_macd`]) as any
                if (m !== undefined && m.value !== undefined) html += `<span style="color:${ind.color}">MACD: ${(m.value || m).toFixed(2)}</span>`
             } else if (ind.type === 'BB' && indRef.current[`${ind.id}_upper`]) {
                const u = param.seriesData.get(indRef.current[`${ind.id}_upper`]) as any
                const l = param.seriesData.get(indRef.current[`${ind.id}_lower`]) as any
                if (u !== undefined && l !== undefined && u.value !== undefined) html += `<span style="color:${ind.color}">BB(${ind.period}): ${(u.value||u).toFixed(2)} / ${(l.value||l).toFixed(2)}</span>`
             } else if (indRef.current[ind.id]) {
                const v = param.seriesData.get(indRef.current[ind.id]) as any
                if (v !== undefined && v.value !== undefined) html += `<span style="color:${ind.color}">${ind.type}${ind.period ? `(${ind.period})` : ''}: ${(v.value || v).toFixed(2)}</span>`
             }
          })
          html += `</div>`
          legendRef.current.innerHTML = html
        }
      }

      const tool = activeToolRef.current
      const inProg = inProgressRef.current
      const svg = svgRef.current
      if (!svg) return
      // Don't gate on !param.time here — the preview uses param.point.x (pixel coords)
      // directly, so it works in empty future space too.
      if (!inProg || tool === 'select' || !param.point || param.point.x < 0 || param.point.y < 0) {
        if (previewElRef.current) previewElRef.current.style.display = 'none'
        return
      }
      const ts = chart.timeScale()
      const x1 = ts.timeToCoordinate((inProg.time1 / 1000) as Time)
      const y1coord = candleSeries.priceToCoordinate(inProg.price1)
      if (x1 === null || y1coord === null) return
      const x2 = param.point.x
      const y2 = param.point.y
      const w = chartContainerRef.current!.clientWidth
      const h = 650
      const needRect = tool === 'rect' || tool === 'measure'
      if (!previewElRef.current || (needRect ? previewElRef.current.tagName !== 'rect' : previewElRef.current.tagName === 'line')) {
        if (previewElRef.current) previewElRef.current.remove()
        const el = document.createElementNS('http://www.w3.org/2000/svg', needRect ? 'rect' : 'line')
        el.setAttribute('stroke', '#D85A30')
        el.setAttribute('stroke-width', '1')
        el.setAttribute('stroke-dasharray', '5 3')
        el.setAttribute('opacity', '0.7')
        if (needRect) el.setAttribute('fill', '#D85A3022')
        else el.setAttribute('fill', 'none')
        svg.appendChild(el)
        previewElRef.current = el
      }
      const el = previewElRef.current
      el.style.display = ''
      if (needRect) {
        el.setAttribute('x', String(Math.min(x1, x2)))
        el.setAttribute('y', String(Math.min(y1coord, y2)))
        el.setAttribute('width', String(Math.abs(x2 - x1)))
        el.setAttribute('height', String(Math.abs(y2 - y1coord)))
      } else {
        let ex2: number = x2, ey2: number = y2
        if (tool === 'ray') {
          const fwd = lineBoxIntersect(x1 as number, y1coord as number, x2, y2, w, h)
          if (fwd) { ex2 = fwd[0]; ey2 = fwd[1] }
        }
        el.setAttribute('x1', String(x1)); el.setAttribute('y1', String(y1coord))
        el.setAttribute('x2', String(ex2)); el.setAttribute('y2', String(ey2))
      }
    })

    // SVG overlay
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:3'
    svg.setAttribute('width', '100%')
    svg.setAttribute('height', String(chartContainerRef.current.clientHeight || 650))
    chartContainerRef.current.style.position = 'relative'
    chartContainerRef.current.appendChild(svg)
    svgRef.current = svg

    // RAF loop
    function rafLoop() {
      rafRef.current = requestAnimationFrame(rafLoop)
      if (!chartRef.current || !svgRef.current) return
      const chart = chartRef.current
      const svg = svgRef.current
      const w = chartContainerRef.current!.clientWidth
      const h = chartContainerRef.current!.clientHeight || 650
      const ts = chart.timeScale()
      const ps = candleSeriesRef.current

      const activeIds = new Set(drawingsRef.current.map(d => d.id))
      svgElsRef.current.forEach((els, id) => {
        if (!activeIds.has(id)) {
          els.forEach(el => el.remove())
          svgElsRef.current.delete(id)
        }
      })

      drawingsRef.current.forEach(d => {
        let els = svgElsRef.current.get(d.id)
        const isSelected = d.id === selectedDrawingIdRef.current

        if (d.type === 'hline') {
          // Rendered natively by LWC via candleSeries.createPriceLine() — no SVG needed
          return
        } else if (d.type === 'segment' || d.type === 'ray') {
          if (!els) {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
            svg.appendChild(line)
            els = [line]
            svgElsRef.current.set(d.id, els)
          }
          const y1 = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const y2 = ps?.priceToCoordinate(d.price2 ?? 0) ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const el = els[0] as SVGLineElement
          if (y1 === null || x1 === null || y2 === null || x2 === null) { el.style.display = 'none'; return }
          el.style.display = ''
          let ex1 = x1, ey1 = y1, ex2 = x2, ey2 = y2
          if (d.type === 'ray') {
            const fwd = lineBoxIntersect(x1 as number, y1 as number, x2 as number, y2 as number, w, h)
            if (fwd) { ex2 = fwd[0] as typeof x1; ey2 = fwd[1] as typeof y1 }
            if (d.extend_left) {
              const bwd = lineBoxIntersect(x2 as number, y2 as number, x1 as number, y1 as number, w, h)
              if (bwd) { ex1 = bwd[0] as typeof x1; ey1 = bwd[1] as typeof y1 }
            }
          }
          el.setAttribute('x1', String(ex1)); el.setAttribute('y1', String(ey1))
          el.setAttribute('x2', String(ex2)); el.setAttribute('y2', String(ey2))
          el.setAttribute('stroke', d.color); el.setAttribute('stroke-width', String(d.line_width))
          if (isSelected) el.setAttribute('stroke-dasharray', '4 3')
          else el.removeAttribute('stroke-dasharray')

        } else if (d.type === 'rect') {
          if (!els) {
            const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            svg.appendChild(rect)
            els = [rect]
            svgElsRef.current.set(d.id, els)
          }
          const y1 = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const y2 = ps?.priceToCoordinate(d.price2 ?? 0) ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const el = els[0] as SVGRectElement
          if (y1 === null || x1 === null || y2 === null || x2 === null) { el.style.display = 'none'; return }
          el.style.display = ''
          el.setAttribute('x', String(Math.min(x1, x2)))
          el.setAttribute('y', String(Math.min(y1, y2)))
          el.setAttribute('width', String(Math.abs(x2 - x1)))
          el.setAttribute('height', String(Math.abs(y2 - y1)))
          el.setAttribute('fill', d.color + '22')
          el.setAttribute('stroke', d.color)
          el.setAttribute('stroke-width', String(d.line_width))
          if (isSelected) el.setAttribute('stroke-dasharray', '4 3')
          else el.removeAttribute('stroke-dasharray')

        } else if (d.type === 'text') {
          if (!els) {
            const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
            fo.setAttribute('width', '200'); fo.setAttribute('height', '40')
            const div = document.createElement('div')
            div.style.cssText = 'font-size:12px;color:' + d.color + ';white-space:nowrap;pointer-events:none'
            div.textContent = d.text ?? ''
            fo.appendChild(div)
            svg.appendChild(fo)
            els = [fo]
            svgElsRef.current.set(d.id, els)
          }
          const y = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const x = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const el = els[0] as SVGForeignObjectElement
          if (y === null || x === null) { el.style.display = 'none'; return }
          el.style.display = ''
          el.setAttribute('x', String(x)); el.setAttribute('y', String(y - 16))

        } else if (d.type === 'measure') {
          if (!els) {
            const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
            fo.setAttribute('width', '100'); fo.setAttribute('height', '40')
            fo.style.overflow = 'visible'
            
            const div = document.createElement('div')
            div.style.cssText = 'position:absolute;background:#1D9E75;color:white;padding:4px 8px;border-radius:4px;font-size:12px;font-weight:500;white-space:nowrap;transform:translate(-50%, -50%);pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,0.2);display:flex;flex-direction:column;align-items:center;gap:2px;'
            const diffDiv = document.createElement('div')
            const priceDiv = document.createElement('div')
            priceDiv.style.cssText = 'font-size:11px;opacity:0.9;'
            div.appendChild(diffDiv)
            div.appendChild(priceDiv)
            fo.appendChild(div)
            
            svg.appendChild(rect)
            svg.appendChild(fo)
            els = [rect, fo]
            svgElsRef.current.set(d.id, els)
          }
          const y1 = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const y2 = ps?.priceToCoordinate(d.price2 ?? 0) ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const rectEl = els[0] as SVGRectElement
          const foEl = els[1] as SVGForeignObjectElement
          
          if (y1 === null || x1 === null || y2 === null || x2 === null || d.price1 == null || d.price2 == null) { 
            rectEl.style.display = 'none'; foEl.style.display = 'none'; return 
          }
          rectEl.style.display = ''
          foEl.style.display = ''
          
          const rx = Math.min(x1, x2)
          const ry = Math.min(y1, y2)
          const rw = Math.max(Math.abs(x2 - x1), 1)
          const rh = Math.max(Math.abs(y2 - y1), 1)

          const isUp = d.price2 >= d.price1
          const color = isUp ? 'rgba(29, 158, 117, 0.25)' : 'rgba(216, 90, 48, 0.25)'
          const strokeColor = isUp ? '#1D9E75' : '#D85A30'

          rectEl.setAttribute('x', String(rx))
          rectEl.setAttribute('y', String(ry))
          rectEl.setAttribute('width', String(rw))
          rectEl.setAttribute('height', String(rh))
          rectEl.setAttribute('fill', color)
          rectEl.setAttribute('stroke', strokeColor)
          rectEl.setAttribute('stroke-width', '1')

          foEl.setAttribute('x', String(rx + rw/2))
          foEl.setAttribute('y', String(ry + rh/2))
          
          const div = foEl.firstElementChild as HTMLDivElement
          div.style.background = strokeColor
          const priceDiff = d.price2 - d.price1
          const pctDiff = (priceDiff / d.price1) * 100
          
          div.children[0].textContent = `${isUp ? '+' : ''}${pctDiff.toFixed(2)}%`
          div.children[1].textContent = `${isUp ? '+' : ''}$${priceDiff.toFixed(2)}`
          if (isSelected) rectEl.setAttribute('stroke-dasharray', '4 3')
          else rectEl.removeAttribute('stroke-dasharray')
          
        } else if (d.type === 'fibonacci') {
          if (!els) {
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g')
            const levels = [0, 0.382, 0.5, 0.618, 1]
            levels.forEach(() => {
               const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
               group.appendChild(line)
            })
            const mainLine = document.createElementNS('http://www.w3.org/2000/svg', 'line')
            mainLine.setAttribute('stroke-dasharray', '4 4')
            group.appendChild(mainLine)
            
            levels.forEach(() => {
               const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
               fo.setAttribute('width', '50'); fo.setAttribute('height', '16')
               fo.style.overflow = 'visible'
               const div = document.createElement('div')
               div.style.cssText = 'font-size:10px;color:rgba(255,255,255,0.8);white-space:nowrap;pointer-events:none;'
               fo.appendChild(div)
               group.appendChild(fo)
            })
            
            svg.appendChild(group)
            els = [group]
            svgElsRef.current.set(d.id, els)
          }
          const y1 = ps?.priceToCoordinate(d.price1 ?? 0) ?? null
          const y2 = ps?.priceToCoordinate(d.price2 ?? 0) ?? null
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          const group = els[0] as SVGGElement
          if (y1 === null || x1 === null || y2 === null || x2 === null || d.price1 == null || d.price2 == null) { 
            group.style.display = 'none'; return 
          }
          group.style.display = ''
          
          const levels = [0, 0.382, 0.5, 0.618, 1]
          const children = group.children // 5 lines + 1 main line + 5 foreignObjects
          for (let i = 0; i < levels.length; i++) {
             const lvl = levels[i]
             const price = d.price1 + (d.price2 - d.price1) * lvl
             const y = ps?.priceToCoordinate(price) ?? 0
             const line = children[i] as SVGLineElement
             line.setAttribute('x1', String(x1))
             line.setAttribute('y1', String(y))
             line.setAttribute('x2', String(w))
             line.setAttribute('y2', String(y))
             line.setAttribute('stroke', d.color)
             line.setAttribute('stroke-width', String(Math.max(0.5, d.line_width * 0.7)))
             if (isSelected) line.setAttribute('stroke-dasharray', '4 3')
             else line.removeAttribute('stroke-dasharray')
             
             const fo = children[6 + i] as SVGForeignObjectElement
             fo.setAttribute('x', String(x1))
             fo.setAttribute('y', String(y - 14))
             const div = fo.firstElementChild as HTMLDivElement
             div.textContent = lvl.toString()
             div.style.color = d.color
          }
          const mainLine = children[5] as SVGLineElement
          mainLine.setAttribute('x1', String(x1))
          mainLine.setAttribute('y1', String(y1))
          mainLine.setAttribute('x2', String(x2))
          mainLine.setAttribute('y2', String(y2))
          mainLine.setAttribute('stroke', d.color)
          mainLine.setAttribute('stroke-width', '1')

        } else if (d.type === 'position_long' || d.type === 'position_short') {
          if (!els) {
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g')
            const rewardRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            const riskRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            rewardRect.setAttribute('fill', 'rgba(29, 158, 117, 0.25)')
            riskRect.setAttribute('fill', 'rgba(216, 90, 48, 0.25)')
            
            const fo = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
            fo.setAttribute('width', '140'); fo.setAttribute('height', '50')
            fo.style.overflow = 'visible'
            const div = document.createElement('div')
            div.style.cssText = 'position:absolute;background:rgba(0,0,0,0.7);color:white;padding:4px 8px;border-radius:4px;font-size:11px;font-weight:500;white-space:nowrap;transform:translate(-50%, -50%);pointer-events:none;border:1px solid rgba(255,255,255,0.1);display:flex;flex-direction:column;align-items:center;gap:2px;'
            for (let i=0; i<3; i++) div.appendChild(document.createElement('div'))
            fo.appendChild(div)
            
            group.appendChild(rewardRect)
            group.appendChild(riskRect)
            group.appendChild(fo)
            svg.appendChild(group)
            els = [group]
            svgElsRef.current.set(d.id, els)
          }

          const entryPrice = d.price1 ?? 0
          const targetPrice = d.price2 ?? 0
          let stopPrice = entryPrice
          try {
            if (d.text) stopPrice = JSON.parse(d.text).stop ?? stopPrice
            else stopPrice = d.type === 'position_long' ? entryPrice - (targetPrice - entryPrice) : entryPrice + (entryPrice - targetPrice)
          } catch (e) { stopPrice = d.type === 'position_long' ? entryPrice - (targetPrice - entryPrice) : entryPrice + (entryPrice - targetPrice) }
          
          const yEntry = ps?.priceToCoordinate(entryPrice) ?? null
          const yTarget = ps?.priceToCoordinate(targetPrice) ?? null
          const yStop = ps?.priceToCoordinate(stopPrice) ?? null
          
          const x1 = d.time1 != null ? ts.timeToCoordinate((d.time1 / 1000) as Time) : null
          const x2 = d.time2 != null ? ts.timeToCoordinate((d.time2 / 1000) as Time) : null
          
          const group = els[0] as SVGGElement
          if (yEntry === null || yTarget === null || yStop === null || x1 === null || x2 === null || d.price1 == null || d.price2 == null) { 
            group.style.display = 'none'; return 
          }
          group.style.display = ''
          
          const rx = Math.min(x1, x2)
          const rw = Math.max(Math.abs(x2 - x1), 1)

          const rewardRect = group.children[0] as SVGRectElement
          const riskRect = group.children[1] as SVGRectElement
          
          const isLong = d.type === 'position_long'
          // Reward box (Entry to Target)
          rewardRect.setAttribute('x', String(rx))
          rewardRect.setAttribute('y', String(Math.min(yEntry, yTarget)))
          rewardRect.setAttribute('width', String(rw))
          rewardRect.setAttribute('height', String(Math.max(Math.abs(yTarget - yEntry), 1)))
          
          // Risk box (Entry to Stop)
          riskRect.setAttribute('x', String(rx))
          riskRect.setAttribute('y', String(Math.min(yEntry, yStop)))
          riskRect.setAttribute('width', String(rw))
          riskRect.setAttribute('height', String(Math.max(Math.abs(yStop - yEntry), 1)))
          
          if (isSelected) {
            rewardRect.setAttribute('stroke', '#1D9E75'); rewardRect.setAttribute('stroke-dasharray', '4 3')
            riskRect.setAttribute('stroke', '#D85A30'); riskRect.setAttribute('stroke-dasharray', '4 3')
          } else {
            rewardRect.removeAttribute('stroke'); rewardRect.removeAttribute('stroke-dasharray')
            riskRect.removeAttribute('stroke'); riskRect.removeAttribute('stroke-dasharray')
          }
          
          const fo = group.children[2] as SVGForeignObjectElement
          fo.setAttribute('x', String(rx + rw/2))
          fo.setAttribute('y', String(yEntry))
          
          const div = fo.firstElementChild as HTMLDivElement
          const riskDist = Math.abs(entryPrice - stopPrice)
          const rewardDist = Math.abs(targetPrice - entryPrice)
          const rrRatio = riskDist > 0 ? (rewardDist / riskDist).toFixed(2) : '?'
          const targetPct = (rewardDist / entryPrice * 100).toFixed(2)
          const stopPct = (riskDist / entryPrice * 100).toFixed(2)
          
          div.children[0].textContent = `Risk/Reward: ${rrRatio}`
          div.children[1].textContent = `Target: ${targetPrice.toFixed(2)} (+${targetPct}%)`
          div.children[1].setAttribute('style', 'color: #1D9E75;')
          div.children[2].textContent = `Stop: ${stopPrice.toFixed(2)} (-${stopPct}%)`
          div.children[2].setAttribute('style', 'color: #D85A30;')
        }
      })

      // Gap zone overlay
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
      if (chartRef.current && chartContainerRef.current) {
        const w = chartContainerRef.current.clientWidth
        const h = chartContainerRef.current.clientHeight || 650
        chartRef.current.applyOptions({ width: w, height: h })
        if (svgRef.current) svgRef.current.setAttribute('height', String(h))
      }
    })
    if (chartContainerRef.current) ro.observe(chartContainerRef.current)

    return () => {
      cancelAnimationFrame(rafRef.current)
      ro.disconnect()
      if (chartRef.current) { chartRef.current.remove(); chartRef.current = null }
      if (svgRef.current) { svgRef.current.remove(); svgRef.current = null }
      svgElsRef.current.forEach(els => els.forEach(el => el.remove()))
      svgElsRef.current.clear()
      gapElsRef.current.forEach(els => els.forEach(el => el.remove()))
      gapElsRef.current.clear()
      if (previewElRef.current) { previewElRef.current.remove(); previewElRef.current = null }
    }
  }, [symbol]) // eslint-disable-line react-hooks/exhaustive-deps

  // true while replay is active — derived from state so it can be an effect dependency
  const replayActive = replayUI !== null

  // Live forming candle from the Finnhub trade stream (intraday only, not during replay)
  useLiveCandle({
    symbol: symbol ?? null,
    frequency,
    enabled: !replayActive && frequency !== 'daily' && frequency !== 'weekly',
    seriesRef: candleSeriesRef,
  })

  // Update candle data + all indicators
  useEffect(() => {
    if (!candleSeriesRef.current || !candlesQuery.data) return
    if (replayActive) return  // replay owns the chart state — don't clobber with live data
    const candles: MinimalCandle[] = mergedCandles   // includes scroll-back history
    const chart = chartRef.current
    if (!chart) return

    try {
    candleSeriesRef.current.setData(
      candles.map(c => ({
        time: toTime(c.timestamp),
        open: c.open, high: c.high, low: c.low, close: c.close,
      }))
    )

    // Scroll to the rightmost candle when the data set changes (symbol/freq/date).
    // Lazy-load prepends set preserveRangeRef — restore that instead so the
    // viewport doesn't jump when older history arrives.
    if (preserveRangeRef.current) {
      try { chart.timeScale().setVisibleRange(preserveRangeRef.current) } catch (_) {}
      preserveRangeRef.current = null
    } else if (scrollToRightRef.current) {
      scrollToRightRef.current = false
      chart.timeScale().scrollToRealTime()
    }

    // Re-apply earnings markers after candle data loads
    refreshMarkers()
    // Redraw alert lines on the (possibly freshly-rebuilt) series after data renders.
    syncAlertLines()

    // ── Dynamic Indicators ───────────────────────────────────────────────────
    const activeInds = indicators.filter(i => i.active)
    const activeKeys = new Set(activeInds.flatMap(i => i.type === 'BB' ? [`${i.id}_upper`, `${i.id}_mid`, `${i.id}_lower`] : i.type === 'MACD' ? [`${i.id}_macd`, `${i.id}_sig`, `${i.id}_hist`] : [i.id]))
    Object.keys(indRef.current).forEach(key => {
      if (!activeKeys.has(key)) {
        chart.removeSeries(indRef.current[key])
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
          time: toTime(c.timestamp), value: c.volume, color: c.close >= c.open ? ind.color + '40' : '#D85A3040',
        })))
      } else if (ind.type === 'VWAP') {
        if (!indRef.current[ind.id]) indRef.current[ind.id] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
        indRef.current[ind.id].setData(calcVWAP(candles))
      } else if (ind.type === 'SMA') {
        if (!indRef.current[ind.id]) indRef.current[ind.id] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
        indRef.current[ind.id].setData(calcSMA(candles, ind.period || 20))
      } else if (ind.type === 'EMA') {
        if (!indRef.current[ind.id]) indRef.current[ind.id] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
        indRef.current[ind.id].setData(calcEMA(candles, ind.period || 20))
      } else if (ind.type === 'BB') {
        if (candles.length >= (ind.period || 20)) {
          const bb = calcBollinger(candles, ind.period ?? 20, ind.mult ?? 2)
          if (!indRef.current[`${ind.id}_upper`]) {
            const bbOpts = { lineWidth: 1 as const, priceLineVisible: false, lastValueVisible: false }
            indRef.current[`${ind.id}_upper`] = chart.addLineSeries({ ...bbOpts, color: ind.color })
            indRef.current[`${ind.id}_mid`]   = chart.addLineSeries({ ...bbOpts, color: ind.color, lineStyle: 2 })
            indRef.current[`${ind.id}_lower`] = chart.addLineSeries({ ...bbOpts, color: ind.color })
          }
          indRef.current[`${ind.id}_upper`].setData(bb.upper)
          indRef.current[`${ind.id}_mid`].setData(bb.mid)
          indRef.current[`${ind.id}_lower`].setData(bb.lower)
        }
      } else if (ind.type === 'RSI') {
        if (candles.length >= (ind.period || 14) + 1) {
          lowerScaleIds.add(ind.id)
          if (!indRef.current[ind.id]) {
            indRef.current[ind.id] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, priceScaleId: ind.id })
            chart.priceScale(ind.id).applyOptions({ visible: true, borderVisible: false })
          }

          const obLevel = ind.obLevel ?? 70
          const osLevel = ind.osLevel ?? 30
          const obColor = ind.obColor ?? '#ef4444'
          const osColor = ind.osColor ?? '#22c55e'

          // Color each RSI point based on its zone
          const rsiData = calcRSI(candles, ind.period || 14).map(pt => ({
            ...pt,
            color: pt.value >= obLevel ? obColor : pt.value <= osLevel ? osColor : ind.color,
          }))
          indRef.current[ind.id].setData(rsiData)

          // Refresh OB/OS reference lines (remove old, add fresh)
          for (const pl of rsiPriceLinesRef.current[ind.id] ?? []) {
            try { indRef.current[ind.id].removePriceLine(pl) } catch (_) {}
          }
          const obLine = indRef.current[ind.id].createPriceLine({
            price: obLevel, color: obColor, lineWidth: 1,
            lineStyle: 2, axisLabelVisible: false, title: '',
          })
          const osLine = indRef.current[ind.id].createPriceLine({
            price: osLevel, color: osColor, lineWidth: 1,
            lineStyle: 2, axisLabelVisible: false, title: '',
          })
          rsiPriceLinesRef.current[ind.id] = [obLine, osLine]

        } else if (indRef.current[ind.id]) {
          try { chart.removeSeries(indRef.current[ind.id]) } catch (_) {}
          delete indRef.current[ind.id]
          delete rsiPriceLinesRef.current[ind.id]
        }
      } else if (ind.type === 'MACD') {
        if (candles.length >= (ind.slow || 26)) {
          lowerScaleIds.add(ind.id)
          const m = calcMACD(candles, ind.fast || 12, ind.slow || 26, ind.signal || 9)
          if (!indRef.current[`${ind.id}_macd`]) {
            indRef.current[`${ind.id}_macd`] = chart.addLineSeries({ color: ind.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, priceScaleId: ind.id })
            indRef.current[`${ind.id}_sig`] = chart.addLineSeries({ color: '#f87171', lineWidth: 1, priceLineVisible: false, lastValueVisible: true, priceScaleId: ind.id })
            indRef.current[`${ind.id}_hist`] = chart.addHistogramSeries({ color: ind.color + '80', priceScaleId: ind.id, lastValueVisible: false, priceLineVisible: false })
            chart.priceScale(ind.id).applyOptions({ visible: true, borderVisible: false })
          }
          indRef.current[`${ind.id}_macd`].setData(m.macd)
          indRef.current[`${ind.id}_sig`].setData(m.signal)
          indRef.current[`${ind.id}_hist`].setData(m.histogram.map(bar => ({
            ...bar, color: bar.value >= 0 ? '#1D9E7580' : '#D85A3080'
          })))
        } else {
          // Remove orphaned MACD series when candles are too short (e.g. empty / new listing)
          ;[`${ind.id}_macd`, `${ind.id}_sig`, `${ind.id}_hist`].forEach(key => {
            if (indRef.current[key]) {
              try { chart.removeSeries(indRef.current[key]) } catch (_) {}
              delete indRef.current[key]
            }
          })
        }
      }
    })

    // ── Scale margins ──
    applyScaleMargins(chart, lowerScaleIds.size)
    lowerCountRef.current = lowerScaleIds.size

    let i = 0
    lowerScaleIds.forEach(id => {
      const margin = 0.15
      const totalMargins = margin * lowerScaleIds.size
      const bottomBase = totalMargins - (i * margin) - margin
      const topBase = 1 - totalMargins + (i * margin)
      chart.priceScale(id).applyOptions({ scaleMargins: { top: topBase, bottom: bottomBase } })
      i++
    })

    } catch (err) {
      console.error('[ResearchChart] indicator render error:', err)
    }

  }, [mergedCandles, indicators, replayActive]) // eslint-disable-line react-hooks/exhaustive-deps

  // Right-click: hit test drawings
  function handleContextMenu(e: React.MouseEvent<HTMLDivElement>) {
    e.preventDefault()
    if (!chartRef.current || !candleSeriesRef.current) return
    const rect = chartContainerRef.current!.getBoundingClientRect()
    const cx = e.clientX - rect.left
    const cy = e.clientY - rect.top
    const w = rect.width
    const h = rect.height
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
      } else if (d.type === 'rect' || d.type === 'measure' || d.type === 'fibonacci' || d.type === 'position_long' || d.type === 'position_short') {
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

    // No drawing hit — offer intraday drill-down on higher-TF charts
    const higherTf: Frequency[] = ['1H', '4H', 'daily', 'weekly']
    if (higherTf.includes(frequencyRef.current)) {
      const t = chartRef.current.timeScale().coordinateToTime(cx) as number | null
      if (t != null) {
        // toTime() stores ET wall-clock times as UTC, so ISO slice gives the correct ET date
        const date = new Date(t * 1000).toISOString().slice(0, 10)
        setCandleCtxMenu({ x: e.clientX, y: e.clientY, date })
      }
    }
  }

  // Keyboard shortcuts
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        inProgressRef.current = null
        if (previewElRef.current) previewElRef.current.style.display = 'none'
        setContextMenu(null)
        setCandleCtxMenu(null)
        setIsFullscreen(false)
      }
      if (e.key === 'Delete' && selectedDrawingId) {
        removeDrawing(selectedDrawingId)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedDrawingId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Lock body scroll when fullscreen
  useEffect(() => {
    document.body.style.overflow = isFullscreen ? 'hidden' : ''
    return () => { document.body.style.overflow = '' }
  }, [isFullscreen])

  function startReplay() {
    const allBars: MinimalCandle[] = replayQuery.data?.candles ?? []
    if (!allBars.length) return

    // Split into static pre-market bars and live session bars (start time ET onwards)
    const openMs        = marketEtMs(replayDate, replayStartTime)
    const openIdx       = allBars.findIndex(b => new Date(b.timestamp).getTime() >= openMs)
    const splitAt       = openIdx > 0 ? openIdx : 0
    const premarketBars = splitAt > 0 ? allBars.slice(0, splitAt) : []
    const secondBars    = splitAt > 0 ? allBars.slice(splitAt) : allBars
    if (!secondBars.length) return

    // ── Pre-build 1-min bars from 1s data (O(n) once) ────────────────────
    const minuteBars = buildReplayBuckets(secondBars, REPLAY_BUCKET_MS)
    if (!minuteBars.length) return

    // ── Pre-compute indicator lookups from 1-min bars (O(1) per tick) ────
    const activeInds = indicatorsRef.current.filter(i => i.active)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lookups: Record<string, Map<Time, any>> = {}
    activeInds.forEach(ind => {
      try {
        if (ind.type === 'Volume') {
          const arr = minuteBars.map(c => ({ time: toTime(c.timestamp), value: c.volume, color: c.close >= c.open ? ind.color + '40' : '#D85A3040' }))
          lookups[ind.id] = new Map(arr.map(p => [p.time, p]))
        } else if (ind.type === 'VWAP') {
          const arr = calcVWAP(minuteBars)
          lookups[ind.id] = new Map(arr.map(p => [p.time, p]))
        } else if (ind.type === 'SMA') {
          const arr = calcSMA(minuteBars, ind.period || 20)
          lookups[ind.id] = new Map(arr.map(p => [p.time, p]))
        } else if (ind.type === 'EMA') {
          const arr = calcEMA(minuteBars, ind.period || 20)
          lookups[ind.id] = new Map(arr.map(p => [p.time, p]))
        } else if (ind.type === 'BB') {
          const bb = calcBollinger(minuteBars, ind.period ?? 20, ind.mult ?? 2)
          lookups[`${ind.id}_upper`] = new Map(bb.upper.map(p => [p.time, p]))
          lookups[`${ind.id}_mid`]   = new Map(bb.mid.map(p => [p.time, p]))
          lookups[`${ind.id}_lower`] = new Map(bb.lower.map(p => [p.time, p]))
        } else if (ind.type === 'RSI') {
          const ob = ind.obLevel ?? 70, os = ind.osLevel ?? 30
          const arr = calcRSI(minuteBars, ind.period || 14).map(pt => ({
            ...pt, color: pt.value >= ob ? (ind.obColor ?? '#ef4444') : pt.value <= os ? (ind.osColor ?? '#22c55e') : ind.color,
          }))
          lookups[ind.id] = new Map(arr.map(p => [p.time, p]))
        } else if (ind.type === 'MACD') {
          const m = calcMACD(minuteBars, ind.fast || 12, ind.slow || 26, ind.signal || 9)
          lookups[`${ind.id}_macd`] = new Map(m.macd.map(p => [p.time, p]))
          lookups[`${ind.id}_sig`]  = new Map(m.signal.map(p => [p.time, p]))
          lookups[`${ind.id}_hist`] = new Map(m.histogram.map(p => [p.time, { ...p, color: p.value >= 0 ? '#1D9E7580' : '#D85A3080' }]))
        }
      } catch (_) {}
    })
    // ── Pre-compute every frame upfront — tick is a pure O(1) array read ──
    const frames = buildFrames(secondBars, lookups, activeInds.map(i => ({ id: i.id, type: i.type })))
    if (!frames.length) return

    replayRef.current = { frames, index: 0, speed: preReplaySpeed }

    // ── Seed chart: static pre-market candles + first forming bar ────────
    const f0 = frames[0]
    try {
      const premarketCandles = buildReplayBuckets(premarketBars, REPLAY_BUCKET_MS)
      const seedData = [
        ...premarketCandles.map(c => ({
          time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close,
        })),
        { time: f0.candle.time, open: f0.candle.open, high: f0.candle.high, low: f0.candle.low, close: f0.candle.close },
      ]
      candleSeriesRef.current?.setData(seedData)
      chartRef.current?.timeScale().scrollToRealTime()
      // No complete minute yet → clear all indicator series to blank slate
      activeInds.forEach(ind => {
        try {
          if (ind.type === 'BB') {
            indRef.current[`${ind.id}_upper`]?.setData([])
            indRef.current[`${ind.id}_mid`]  ?.setData([])
            indRef.current[`${ind.id}_lower`]?.setData([])
          } else if (ind.type === 'MACD') {
            indRef.current[`${ind.id}_macd`]?.setData([])
            indRef.current[`${ind.id}_sig`] ?.setData([])
            indRef.current[`${ind.id}_hist`]?.setData([])
          } else if (indRef.current[ind.id]) {
            indRef.current[ind.id].setData([])
          }
        } catch (_) {}
      })
    } catch (err) { console.error('[startReplay] seed error:', err) }

    // ── Sync pane to first second's real timestamp ────────────────────────
    paneAdvanceRef.current?.(f0.realTs)

    // ── One React state update for the controls bar ───────────────────────
    const ui = { index: 0, total: frames.length, playing: true, speed: preReplaySpeed }
    replayUIRef.current = ui
    setReplayUI(ui)

    if (replayRafRef.current) clearTimeout(replayRafRef.current)

    // ── Simple tick: read pre-computed frame and apply it ────────────────
    // All OHLCV accumulation and indicator lookups were done in buildFrames().
    // The tick does zero computation — it just applies a pre-built result.
    // One setTimeout per frame; no elapsed accumulation; no burst risk.
    function tick() {
      const rep = replayRef.current
      if (!rep || !replayUIRef.current?.playing) return   // paused → loop stops

      const { frames: frms, index } = rep
      const frame = frms[index]

      // Apply forming-bar candle update
      try { candleSeriesRef.current?.update(frame.candle) } catch (_) {}

      // Apply any indicator updates that fired at this minute boundary
      frame.indUpdates.forEach(({ key, pt }) => {
        try { indRef.current[key]?.update(pt) } catch (_) {}
      })

      // Advance pane to this second's real wall-clock timestamp
      paneAdvanceRef.current?.(frame.realTs)

      // Direct DOM updates (zero React renders per tick)
      const total = frms.length
      if (replayProgressRef.current)
        replayProgressRef.current.style.width = `${((index + 1) / total * 100).toFixed(1)}%`
      if (replayCtrRef.current)
        replayCtrRef.current.textContent = `${index + 1}/${total}`
      if (replayTimeDisplayRef.current)
        try { replayTimeDisplayRef.current.textContent = format(new Date(frame.realTs), 'HH:mm:ss') } catch (_) {}
      if (replayUIRef.current) replayUIRef.current = { ...replayUIRef.current, index }

      rep.index++

      if (rep.index >= total) {
        replayRef.current = null
        const done = { index: total - 1, total, playing: false, speed: replayUIRef.current?.speed ?? 1 }
        replayUIRef.current = done
        setReplayUI(done)
        return
      }

      // Delay = real market-time gap to the next bar ÷ speed.
      // Polygon only returns bars for seconds with actual trades, so consecutive
      // bars may be N seconds apart. Using the gap keeps the replay clock in sync
      // with the wall clock at 1× — "real-time" means the displayed time advances
      // at the same rate as actual time, pausing when no trades occurred.
      // Cap at 30 s so a long sparse gap doesn't freeze the UI.
      const gapMs = Math.min(frms[rep.index].realTs - frame.realTs, 30_000)
      replayRafRef.current = window.setTimeout(tick, Math.max(16, gapMs / rep.speed))
    }

    replayTickRef.current = tick
    // First tick: use gap between frame 0 → frame 1 (same logic as in the loop)
    const firstGap = frames.length > 1
      ? Math.min(frames[1].realTs - frames[0].realTs, 30_000)
      : 1000
    replayRafRef.current = window.setTimeout(tick, Math.max(16, firstGap / preReplaySpeed))
  }

  function stopReplay() {
    if (replayRafRef.current) { clearTimeout(replayRafRef.current); replayRafRef.current = 0 }
    replayTickRef.current = null
    replayRef.current    = null
    replayUIRef.current  = null
    setReplayUI(null)        // replayUI→null flips replayActive→false, triggering live-data restore
    paneAdvanceRef.current?.(0)
  }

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

  if (!symbol) {
    return (
      <div className={styles.empty}>
        Select a symbol from the scanner or watchlist
      </div>
    )
  }

  return (
    <div className={`${styles.wrapper} ${isFullscreen ? styles.wrapperFullscreen : ''}`}>
      {/* Outer flex-row: primary column (toolbar + chart) alongside secondary ChartPane */}
      <div style={isFullscreen
        ? { display: 'flex', flexDirection: 'row', flex: 1, minHeight: 0 }
        : { display: 'flex', flexDirection: 'row', flexShrink: 0 }
      }>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
      <div className={styles.toolbar}>
        <div className={styles.tickerSearch}>
          <input
            className={styles.tickerInput}
            placeholder="Symbol..."
            value={tickerInput}
            onChange={e => setTickerInput(e.target.value.toUpperCase())}
            onKeyDown={e => {
              if (e.key === 'Enter' && tickerInput.trim()) {
                onSymbolChange?.(tickerInput.trim())
                setTickerInput('')
                e.currentTarget.blur()
              }
              if (e.key === 'Escape') {
                setTickerInput('')
                e.currentTarget.blur()
              }
            }}
            maxLength={10}
          />
          {symbol && <span className={styles.symbolLabel}>{symbol}</span>}
        </div>
        <div className={styles.freqRow}>
          {FREQUENCIES.map(f => (
            <button
              key={f}
              className={`${styles.freqBtn} ${frequency === f ? styles.freqActive : ''}`}
              onClick={() => setFrequency(f)}
            >
              {f}
            </button>
          ))}
        </div>
        <div className={styles.dateNav}>
          <button
            className={styles.dateNavBtn}
            onClick={() => setChartDate(prev => prevWeekday(prev))}
            title="Previous trading day"
          >‹</button>
          <input
            type="date"
            className={styles.dateInput}
            value={chartDate}
            max={todayStr}
            onChange={e => e.target.value && setChartDate(e.target.value)}
          />
          <button
            className={styles.dateNavBtn}
            onClick={() => setChartDate(prev => nextWeekday(prev, todayStr))}
            disabled={chartDate >= todayStr}
            title="Next trading day"
          >›</button>
          {chartDate < todayStr && (
            <button
              className={styles.todayBtn}
              onClick={() => setChartDate(todayStr)}
            >Today</button>
          )}
          {splitView && (
            <button
              className={`${styles.dateNavBtn} ${linkDates ? styles.dateNavBtnActive : ''}`}
              onClick={() => setLinkDates(v => !v)}
              title={linkDates ? 'Unlink chart dates' : 'Link chart dates'}
              style={{ padding: '2px 5px' }}
            >
              <svg width="13" height="10" viewBox="0 0 13 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4.5 5h4"/>
                <path d="M2 3.5A2 2 0 0 1 4 1.5h1.5a2 2 0 0 1 0 4H4A2 2 0 0 1 2 3.5z"/>
                <path d="M7.5 4.5h1.5a2 2 0 0 1 0 4H7.5A2 2 0 0 1 7 5"/>
              </svg>
            </button>
          )}
        </div>
        <div className={styles.indRow}>
          {/* Active indicator chips */}
          {indicators.filter(i => i.active).map(ind => (
            <span
              key={ind.id}
              className={styles.chip}
              style={{ borderColor: ind.color, color: ind.color }}
            >
              {ind.type === 'SMA' || ind.type === 'EMA'
                ? `${ind.type} ${ind.period}`
                : ind.type === 'RSI'
                ? `RSI ${ind.period}`
                : ind.type === 'BB'
                ? `BB ${ind.period}`
                : ind.type}
            </span>
          ))}
          {/* Studies button + anchored popover */}
          <div className={styles.studiesWrap}>
            <button
              className={`${styles.studiesBtn} ${showIndicatorMenu ? styles.studiesBtnActive : ''}`}
              onClick={() => setShowIndicatorMenu(v => !v)}
            >
              Studies{indicators.filter(i => i.active).length > 0
                ? ` · ${indicators.filter(i => i.active).length}`
                : ''}
            </button>
            {showIndicatorMenu && (
              <IndicatorMenu
                indicators={indicators}
                setIndicators={setIndicators}
              />
            )}
            {showIndicatorMenu && (
              <div
                style={{ position: 'fixed', inset: 0, zIndex: 49 }}
                onClick={() => setShowIndicatorMenu(false)}
              />
            )}
          </div>

          {/* Gap zones toggle */}
          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => setShowGaps(v => !v)}
            style={showGaps ? {
              background: 'var(--text-primary)', color: 'var(--bg-primary)',
              fontWeight: 600, borderColor: 'var(--text-primary)',
            } : {}}
          >
            Gaps
          </button>

          {/* Daily SMA overlay toggle (only meaningful on intraday frames) */}
          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => setShowDailySMAs(v => !v)}
            title="Overlay daily SMA 10/20/50/100/200 on intraday charts"
            style={showDailySMAs ? {
              background: 'var(--text-primary)', color: 'var(--bg-primary)',
              fontWeight: 600, borderColor: 'var(--text-primary)',
            } : {}}
          >
            D-SMA
          </button>

          {/* ATR extension from 50 SMA (daily only) */}
          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => setShowATRBands(v => !v)}
            title="Show candles extended ≥7× ATR from 50 SMA (daily)"
            style={showATRBands ? {
              background: 'var(--text-primary)', color: 'var(--bg-primary)',
              fontWeight: 600, borderColor: 'var(--text-primary)',
            } : {}}
          >
            ATR Ext
          </button>

          {/* Replay toggle */}
          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => {
              setShowReplay(v => !v)
              if (showReplay) stopReplay()
            }}
            title="Replay a trading day bar by bar"
            style={(showReplay || replayUI) ? {
              background: 'var(--text-primary)', color: 'var(--bg-primary)',
              fontWeight: 600, borderColor: 'var(--text-primary)',
            } : {}}
          >
            ▶ Replay
          </button>

          {/* Split view toggle */}
          <button
            className={`${styles.chip} ${styles.chipBtn}`}
            onClick={() => setSplitView(v => !v)}
            title="Split: view same ticker on a second timeframe"
            style={splitView ? {
              background: 'var(--text-primary)', color: 'var(--bg-primary)',
              fontWeight: 600, borderColor: 'var(--text-primary)',
            } : {}}
          >
            <svg width="13" height="10" viewBox="0 0 13 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" style={{ verticalAlign: 'middle' }}>
              <rect x="0.7" y="0.7" width="4.6" height="8.6" rx="1" />
              <rect x="7.7" y="0.7" width="4.6" height="8.6" rx="1" />
            </svg>
          </button>

          {/* Fullscreen toggle */}
          <button
            className={`${styles.chip} ${styles.chipBtn} ${styles.fsBtn}`}
            onClick={() => setIsFullscreen(v => !v)}
            title={isFullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
          >
            {isFullscreen ? (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <path d="M3 0v3H0"/><path d="M10 3H7V0"/><path d="M7 10V7h3"/><path d="M0 7h3v3"/>
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <path d="M0 3V0h3"/><path d="M7 0h3v3"/><path d="M10 7v3H7"/><path d="M3 10H0V7"/>
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Replay controls bar */}
      {showReplay && (
        <div className={styles.replayBar}>
          <input
            type="date"
            className={styles.replayDateInput}
            value={replayDate}
            max={todayStr}
            onChange={e => {
              if (!e.target.value) return
              setReplayDate(e.target.value)
              stopReplay()
            }}
          />
          <input
            type="time"
            className={styles.replayDateInput}
            value={replayStartTime}
            min="04:00"
            max="19:55"
            step="60"
            style={{ width: 90 }}
            title="Replay start time (ET)"
            onChange={e => {
              if (!e.target.value) return
              setReplayStartTime(e.target.value)
              stopReplay()
            }}
          />
          <span style={{ fontSize: 10, color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>ET</span>
          {/* Speed selector always visible — lets user set pace before clicking Play */}
          <select
            className={styles.replaySpeed}
            value={replayUI ? replayUI.speed : preReplaySpeed}
            onChange={e => {
              const speed = Number(e.target.value)
              setPreReplaySpeed(speed)
              if (replayRef.current) replayRef.current.speed = speed
              if (replayUIRef.current) {
                const next = { ...replayUIRef.current, speed }
                replayUIRef.current = next
                setReplayUI(next)
              }
            }}
          >
            {[1, 5, 30, 60, 120].map(s => <option key={s} value={s}>{s}×</option>)}
          </select>

          {replayQuery.isLoading ? (
            <span className={styles.replayLoading}>Loading…</span>
          ) : !replayUI ? (
            <button
              className={styles.replayPlayBtn}
              onClick={startReplay}
              disabled={!replayQuery.data?.candles?.length}
              title={!replayQuery.data?.candles?.length ? 'No data for this date' : 'Start replay'}
            >
              ▶ Play
            </button>
          ) : (
            <>
              <button
                className={styles.replayPlayBtn}
                onClick={() => {
                  const playing = !replayUIRef.current?.playing
                  const next = replayUIRef.current ? { ...replayUIRef.current, playing } : null
                  replayUIRef.current = next
                  setReplayUI(next)
                  if (playing && replayRef.current && replayTickRef.current) {
                    // setTimeout loop self-stopped when paused; restart it
                    const msPerBar = Math.max(16, 1000 / replayRef.current.speed)
                    replayRafRef.current = window.setTimeout(replayTickRef.current, msPerBar)
                  }
                }}
              >
                {replayUI.playing ? '⏸ Pause' : '▶ Resume'}
              </button>
              <button className={styles.replayStopBtn} onClick={stopReplay}>⏹ Stop</button>
              <div className={styles.replayProgressWrap}>
                {/* width updated imperatively by RAF */}
                <div
                  ref={replayProgressRef}
                  className={styles.replayProgressFill}
                  style={{ width: `${((replayUI.index + 1) / replayUI.total) * 100}%` }}
                />
              </div>
              {/* text content updated imperatively by RAF */}
              <span ref={replayCtrRef} className={styles.replayCtr}>
                {replayUI.index + 1}/{replayUI.total}
              </span>
              <span ref={replayTimeDisplayRef} className={styles.replayTime}>
                {replayRef.current?.frames[replayUI.index]
                  ? format(new Date(replayRef.current.frames[replayUI.index].realTs), 'HH:mm:ss')
                  : ''}
              </span>
            </>
          )}
        </div>
      )}

      <div style={isFullscreen
        ? { display: 'flex', flexDirection: 'row', flex: 1, minHeight: 0 }
        : { display: 'flex', flexDirection: 'row', height: 650, flexShrink: 0 }
      }>
        <DrawingToolbar activeTool={activeTool} onToolChange={setActiveTool} />

        {/* Primary chart */}
        <div style={{ position: 'relative', flex: 1, minWidth: 0, ...(isFullscreen ? {} : { height: 650 }) }}>
          <div ref={legendRef} className={styles.legend} />
          {showATRBands && frequency === 'daily' && atrExtension !== null && (
            <div style={{
              position: 'absolute', bottom: 8, right: 8, zIndex: 4,
              fontSize: 12, fontWeight: 700, letterSpacing: '0.03em',
              padding: '3px 8px', borderRadius: 4, pointerEvents: 'none',
              background: 'rgba(12,12,12,0.65)',
              color: Math.abs(atrExtension) >= 7 ? '#FDE047' : '#e5e7eb',
              border: Math.abs(atrExtension) >= 7 ? '1px solid #FDE04760' : '1px solid rgba(229,231,235,0.2)',
            }}>
              {atrExtension >= 0 ? '+' : ''}{atrExtension.toFixed(2)}× ATR
            </div>
          )}
          <div
            ref={chartContainerRef}
            style={{ height: isFullscreen ? '100%' : 650, cursor: activeTool !== 'select' ? 'crosshair' : 'default' }}
            onContextMenu={handleContextMenu}
          />
        </div>

      </div>
        </div>

        {/* Secondary chart pane — same symbol, independent timeframe */}
        {splitView && symbol && (
          <ChartPane
            symbol={symbol}
            defaultFrequency="1H"
            onClose={() => setSplitView(false)}
            replayDate={showReplay ? replayDate : undefined}
            controlledDate={linkDates ? chartDate : undefined}
            onControlledDateChange={linkDates ? setChartDate : undefined}
            onSetAdvanceCb={cb => {
              paneAdvanceRef.current = cb
              // If callback registers mid-replay, immediately sync pane to current position
              if (cb && replayRef.current) {
                const rep = replayRef.current
                const ts = rep.frames[rep.index]?.realTs ?? 0
                if (ts > 0) cb(ts)
              }
            }}
          />
        )}
      </div>

      {candlesQuery.isLoading && (
        <div className={styles.loading}>Loading candles...</div>
      )}

      {!isFullscreen && <StatsTable symbol={symbol} />}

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
          {(contextMenu.drawing.type === 'ray') && (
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

      {/* Candle right-click: intraday drill-down */}
      {candleCtxMenu && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 99 }}
            onClick={() => setCandleCtxMenu(null)}
            onContextMenu={e => { e.preventDefault(); setCandleCtxMenu(null) }}
          />
          <div
            className={styles.ctxMenu}
            style={{ top: candleCtxMenu.y, left: candleCtxMenu.x, zIndex: 100, minWidth: 170 }}
            onMouseDown={e => e.stopPropagation()}
          >
            <div className={styles.ctxLabel} style={{ padding: '0 2px 4px' }}>
              {candleCtxMenu.date}
            </div>
            {(['1min', '5min', '15min'] as Frequency[]).map(f => (
              <button
                key={f}
                className={styles.ctxItem}
                onClick={() => {
                  setFrequency(f)
                  setChartDate(candleCtxMenu.date)
                  setCandleCtxMenu(null)
                }}
              >
                View intraday &nbsp;<span style={{ opacity: 0.55 }}>{f}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
