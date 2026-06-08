/**
 * StudyReplayChart — animated replay panel for a Chart Study.
 *
 * Shows below the annotation chart in StudyEditor. Collapsed by default.
 * Supports the same frequencies and raindrop view as the trade ReplayPage.
 */
import { useEffect, useRef, useState, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  createChart, CrosshairMode, IChartApi, ISeriesApi, IPriceLine, Time, LineData,
} from 'lightweight-charts'
import { useAppStore } from '../../store/appStore'
import { getStudyCandles, getStudyRaindropData } from '../../services/api'
import { calcSMA, calcVWAP, calcBollinger, MinimalCandle, toTime } from '../../utils/chartMath'
import RaindropsChart, { VisibleRange } from '../replay/RaindropsChart'
import { AnnotationItem } from './ChartComment'
import styles from './ChartStudyPage.module.css'

interface Study {
  id: string
  symbol: string
  study_date: string
}

const CANDLE_FREQS = ['1min', '5min', '15min'] as const
const TICK_FREQS   = ['5sec', '10sec', '30sec'] as const
const ALL_FREQS    = [...TICK_FREQS, ...CANDLE_FREQS] as const
type Freq = typeof ALL_FREQS[number]

const BUCKET_OPTIONS = [5, 10, 15, 30, 60] as const
type BucketSec = typeof BUCKET_OPTIONS[number]
type ChartView = 'both' | 'candles' | 'raindrops'

// Milliseconds per candle for each minute-level frequency
const FREQ_TO_MS: Partial<Record<Freq, number>> = {
  '1min': 60_000, '5min': 300_000, '15min': 900_000,
}

/**
 * Given an array of 1-second bars and a cursor position, build the chart state
 * as it would appear at that moment: all completed candles in the selected
 * frequency, plus one forming candle built from the seconds accumulated so far
 * in the current bucket.
 */
function buildSecondPlaybackState(
  secondBars: MinimalCandle[],
  upToIdx: number,
  bucketMs: number,
  allCandles: MinimalCandle[],
): MinimalCandle[] {
  if (upToIdx < 0 || upToIdx >= secondBars.length) return allCandles
  const curTs    = new Date(secondBars[upToIdx].timestamp).getTime()
  const bktStart = Math.floor(curTs / bucketMs) * bucketMs
  const pastCandles = allCandles.filter(c => new Date(c.timestamp).getTime() < bktStart)
  // Gather seconds in the current bucket up to upToIdx (walk backwards, it's faster)
  const bktSeconds: MinimalCandle[] = []
  for (let i = upToIdx; i >= 0; i--) {
    const t = new Date(secondBars[i].timestamp).getTime()
    if (t < bktStart) break
    bktSeconds.unshift(secondBars[i])
  }
  if (!bktSeconds.length) return pastCandles
  return [...pastCandles, {
    timestamp: new Date(bktStart).toISOString(),
    open:      bktSeconds[0].open,
    high:      Math.max(...bktSeconds.map(s => s.high)),
    low:       Math.min(...bktSeconds.map(s => s.low)),
    close:     bktSeconds[bktSeconds.length - 1].close,
    volume:    bktSeconds.reduce((sum, s) => sum + s.volume, 0),
  }]
}

export default function StudyReplayChart({ study, replayLines = [] }: { study: Study; replayLines?: AnnotationItem[] }) {
  const [open, setOpen] = useState(false)

  if (!open) {
    return (
      <div style={{ marginTop: 8 }}>
        <button
          className={styles.chip}
          style={{ width: '100%', justifyContent: 'center', display: 'flex', gap: 6, padding: '8px 0' }}
          onClick={() => setOpen(true)}
        >
          ▶ Open replay
        </button>
      </div>
    )
  }

  return <ReplayPanel study={study} replayLines={replayLines} onClose={() => setOpen(false)} />
}

// ── Inner panel (only mounted when open) ─────────────────────────────────────

function ReplayPanel({ study, replayLines, onClose }: { study: Study; replayLines: AnnotationItem[]; onClose: () => void }) {
  const theme = useAppStore(s => s.theme)

  const [freq, setFreq]                   = useState<Freq>('1min')
  const [forceRefresh, setForceRefresh]   = useState(false)
  const [showSMA20, setShowSMA20]         = useState(false)
  const [showSMA50, setShowSMA50]         = useState(false)
  const [showVWAP, setShowVWAP]           = useState(true)
  const [showBB, setShowBB]               = useState(false)
  const [showVolume, setShowVolume]       = useState(true)
  const [isPlaying, setIsPlaying]         = useState(false)
  const [playbackIdx, setPlaybackIdx]     = useState(0)
  const [playbackSpeed, setPlaybackSpeed] = useState(1)
  const [chartView, setChartView]         = useState<ChartView>('candles')
  const [bucketSeconds, setBucketSeconds] = useState<BucketSec>(30)
  const [visibleRange, setVisibleRange]   = useState<VisibleRange | null>(null)

  const playbackRef          = useRef<ReturnType<typeof setInterval> | null>(null)
  const playbackSpeedRef     = useRef(playbackSpeed)
  const chartRef             = useRef<IChartApi | null>(null)
  const candleSeriesRef      = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeSeriesRef      = useRef<ISeriesApi<'Histogram'> | null>(null)
  const indRef = useRef<{
    vwap:    ISeriesApi<'Line'> | null
    sma20:   ISeriesApi<'Line'> | null
    sma50:   ISeriesApi<'Line'> | null
    bbUpper: ISeriesApi<'Line'> | null
    bbMid:   ISeriesApi<'Line'> | null
    bbLower: ISeriesApi<'Line'> | null
  }>({ vwap: null, sma20: null, sma50: null, bbUpper: null, bbMid: null, bbLower: null })
  const chartContainerRef    = useRef<HTMLDivElement>(null)
  const replayPriceLinesRef  = useRef<{ id: string; line: IPriceLine }[]>([])

  // ── Queries ────────────────────────────────────────────────────────────────
  const { data: candleData, isLoading, error } = useQuery({
    queryKey: ['study-replay-candles', study.id, freq, forceRefresh],
    queryFn:  () => getStudyCandles(study.id, freq, forceRefresh, 0),
    staleTime: Infinity,
  })

  const { data: raindropData, isLoading: rdLoading, error: rdError } = useQuery({
    queryKey: ['study-raindrops', study.id, bucketSeconds],
    queryFn:  () => getStudyRaindropData(study.id, bucketSeconds),
    enabled:  chartView !== 'candles',
  })

  // 1-second bars for intracandle playback animation (only for minute-level freqs)
  const { data: secondBarData } = useQuery({
    queryKey: ['study-second-bars', study.id, forceRefresh],
    queryFn:  () => getStudyCandles(study.id, '1sec', forceRefresh, 0),
    staleTime: Infinity,
    enabled: (CANDLE_FREQS as readonly string[]).includes(freq),
  })

  const candles: MinimalCandle[] = candleData?.candles ?? []
  const bucketMs = FREQ_TO_MS[freq] ?? 0

  // Trim 1sec bars to start no earlier than the first 1min candle so the replay
  // doesn't spend time on pre-market seconds where pastCandles is always empty.
  const secondBars: MinimalCandle[] = (() => {
    const raw = secondBarData?.candles ?? []
    if (!raw.length || !candles.length) return raw
    const firstCandleTs = new Date(candles[0].timestamp).getTime()
    const startIdx = raw.findIndex(b => new Date(b.timestamp).getTime() >= firstCandleTs)
    return startIdx > 0 ? raw.slice(startIdx) : raw
  })()

  // Use second-bar playback for minute-level freqs when second data is available
  const useSecondPlayback = bucketMs > 0 && secondBars.length > 0

  // ── Theme helper ───────────────────────────────────────────────────────────
  const isDark = useCallback(() => {
    if (theme === 'dark')  return true
    if (theme === 'light') return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }, [theme])

  // ── Chart init ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!chartContainerRef.current) return
    const dark = isDark()
    const chart = createChart(chartContainerRef.current, {
      width:     chartContainerRef.current.clientWidth,
      height:    650,
      crosshair: { mode: CrosshairMode.Normal },
      layout: {
        background: { color: 'transparent' },
        textColor:  dark ? '#9e9e99' : '#6b6b67',
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      },
      timeScale: { timeVisible: true, secondsVisible: false },
    })

    const cs = chart.addCandlestickSeries({
      upColor: '#1D9E75', downColor: '#D85A30',
      borderUpColor: '#1D9E75', borderDownColor: '#D85A30',
      wickUpColor: '#1D9E75', wickDownColor: '#D85A30',
    })
    const vs = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume' })
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })

    chartRef.current        = chart
    candleSeriesRef.current = cs
    volumeSeriesRef.current = vs

    const onRangeChange = (range: { from: Time; to: Time } | null) => {
      if (range) setVisibleRange({ from: range.from as number, to: range.to as number })
    }
    chart.timeScale().subscribeVisibleTimeRangeChange(onRangeChange)

    const onResize = () => {
      if (chartContainerRef.current)
        chart.applyOptions({ width: chartContainerRef.current.clientWidth })
    }
    window.addEventListener('resize', onResize)

    return () => {
      window.removeEventListener('resize', onResize)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onRangeChange)
      chart.remove()
      chartRef.current        = null
      candleSeriesRef.current = null
      volumeSeriesRef.current = null
      replayPriceLinesRef.current = []
      indRef.current = { vwap: null, sma20: null, sma50: null, bbUpper: null, bbMid: null, bbLower: null }
    }
  }, [])

  // ── Theme sync ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!chartRef.current) return
    const dark = isDark()
    chartRef.current.applyOptions({
      layout: { textColor: dark ? '#9e9e99' : '#6b6b67' },
      grid: {
        vertLines: { color: dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      },
    })
  }, [theme, isDark])

  // Sync price lines from the static chart ("show in replay" checkbox)
  useEffect(() => {
    const series = candleSeriesRef.current
    if (!series) return

    // Remove lines no longer in replayLines
    replayPriceLinesRef.current = replayPriceLinesRef.current.filter(entry => {
      if (!replayLines.find(r => r.id === entry.id)) {
        try { series.removePriceLine(entry.line) } catch {}
        return false
      }
      return true
    })

    // Add or update
    replayLines.forEach(item => {
      if (item.targetPrice === undefined) return
      const existing = replayPriceLinesRef.current.find(e => e.id === item.id)
      if (existing) {
        existing.line.applyOptions({ price: item.targetPrice, color: item.color ?? '#D85A30', lineWidth: item.lineWidth ?? 1 })
      } else {
        const line = series.createPriceLine({
          price: item.targetPrice,
          color: item.color ?? '#D85A30',
          lineWidth: item.lineWidth ?? 1,
          lineStyle: 1,
          axisLabelVisible: true,
          title: '',
        })
        replayPriceLinesRef.current.push({ id: item.id, line })
      }
    })
  }, [replayLines])

  // Show seconds in time scale when playing back with second-level data
  useEffect(() => {
    chartRef.current?.applyOptions({
      timeScale: { timeVisible: true, secondsVisible: isPlaying && useSecondPlayback },
    })
  }, [isPlaying, useSecondPlayback])

  // ── Indicator helpers ──────────────────────────────────────────────────────
  // Create a named indicator series if it doesn't exist yet, otherwise return it.
  const ensureInd = useCallback((
    key: keyof typeof indRef.current, color: string, width: 1|2|3|4 = 1
  ): ISeriesApi<'Line'> => {
    if (!indRef.current[key]) {
      indRef.current[key] = chartRef.current!.addLineSeries({
        color, lineWidth: width,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      })
    }
    return indRef.current[key]!
  }, [])

  const removeInd = useCallback((key: keyof typeof indRef.current) => {
    const s = indRef.current[key]
    if (s) { try { chartRef.current?.removeSeries(s) } catch {} indRef.current[key] = null }
  }, [])

  // Update indicator data for the given candle slice (called on full render AND each playback step)
  const updateIndicators = useCallback((candleSet: MinimalCandle[]) => {
    if (!chartRef.current || !candleSet.length) return
    showVWAP  ? ensureInd('vwap',  '#7F77DD', 2).setData(calcVWAP(candleSet))    : removeInd('vwap')
    showSMA20 && candleSet.length >= 20
      ? ensureInd('sma20', '#378ADD').setData(calcSMA(candleSet, 20))             : (!showSMA20 && removeInd('sma20'))
    showSMA50 && candleSet.length >= 50
      ? ensureInd('sma50', '#BA7517').setData(calcSMA(candleSet, 50))             : (!showSMA50 && removeInd('sma50'))
    if (showBB && candleSet.length >= 20) {
      const { upper, mid, lower } = calcBollinger(candleSet)
      ensureInd('bbUpper', 'rgba(216,90,48,0.5)').setData(upper)
      ensureInd('bbMid',   'rgba(216,90,48,0.35)').setData(mid)
      ensureInd('bbLower', 'rgba(216,90,48,0.5)').setData(lower)
    } else if (!showBB) {
      removeInd('bbUpper'); removeInd('bbMid'); removeInd('bbLower')
    }
  }, [showVWAP, showSMA20, showSMA50, showBB, ensureInd, removeInd])

  // ── Full render ────────────────────────────────────────────────────────────
  const renderFull = useCallback((candleSet: MinimalCandle[]) => {
    if (!candleSeriesRef.current || !chartRef.current || !candleSet.length) return
    candleSeriesRef.current.setData(
      candleSet.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
    )
    if (volumeSeriesRef.current && showVolume)
      volumeSeriesRef.current.setData(
        candleSet.map(c => ({
          time: toTime(c.timestamp), value: c.volume,
          color: c.close >= c.open ? 'rgba(29,158,117,0.4)' : 'rgba(216,90,48,0.4)',
        }))
      )
    updateIndicators(candleSet)
    chartRef.current.timeScale().fitContent()
  }, [showVolume, updateIndicators])

  useEffect(() => {
    if (!candles.length) return
    setIsPlaying(false)
    setPlaybackIdx(Infinity)   // sentinel: "at end" regardless of playback mode
    if (playbackRef.current) clearInterval(playbackRef.current)
    renderFull(candles)
  }, [candleData, showVWAP, showSMA20, showSMA50, showBB, showVolume])

  // Keep speed ref in sync so the running interval always sees the latest value
  useEffect(() => { playbackSpeedRef.current = playbackSpeed }, [playbackSpeed])

  // ── Playback ───────────────────────────────────────────────────────────────
  const stopPlayback = useCallback(() => {
    if (playbackRef.current) clearInterval(playbackRef.current)
    playbackRef.current = null
    setIsPlaying(false)
  }, [])

  const startPlayback = useCallback((startIdx?: number) => {
    if (!candleSeriesRef.current || !candles.length) return
    if (playbackRef.current) clearInterval(playbackRef.current)
    setIsPlaying(true)

    if (useSecondPlayback) {
      let idx = startIdx ?? (playbackIdx >= secondBars.length ? 0 : playbackIdx)
      let lastFired = performance.now()
      const tick = () => {
        const speed = playbackSpeedRef.current
        const interval = Math.max(16, 200 / speed)
        const now = performance.now()
        if (now - lastFired < interval) {
          playbackRef.current = setTimeout(tick, interval - (now - lastFired)) as any
          return
        }
        lastFired = now
        setPlaybackIdx(idx)
        const state = buildSecondPlaybackState(secondBars, idx, bucketMs, candles)
        candleSeriesRef.current?.setData(
          state.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
        )
        if (volumeSeriesRef.current && showVolume)
          volumeSeriesRef.current.setData(
            state.map(c => ({
              time: toTime(c.timestamp), value: c.volume,
              color: c.close >= c.open ? 'rgba(29,158,117,0.4)' : 'rgba(216,90,48,0.4)',
            }))
          )
        updateIndicators(state)
        idx++
        if (idx >= secondBars.length) { stopPlayback(); return }
        playbackRef.current = setTimeout(tick, Math.max(16, 200 / playbackSpeedRef.current)) as any
      }
      playbackRef.current = setTimeout(tick, Math.max(16, 200 / playbackSpeedRef.current)) as any
      return
    }

    // Candle-step playback for tick frequencies or when second bars are unavailable
    let idx = startIdx ?? (playbackIdx >= candles.length ? 1 : playbackIdx)
    const tick = () => {
      idx++
      setPlaybackIdx(idx)
      const sl = candles.slice(0, idx)
      candleSeriesRef.current?.setData(
        sl.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
      )
      if (volumeSeriesRef.current && showVolume)
        volumeSeriesRef.current.setData(
          sl.map(c => ({
            time: toTime(c.timestamp), value: c.volume,
            color: c.close >= c.open ? 'rgba(29,158,117,0.4)' : 'rgba(216,90,48,0.4)',
          }))
        )
      if (idx >= candles.length) { stopPlayback(); return }
      playbackRef.current = setTimeout(tick, Math.max(50, 400 / playbackSpeedRef.current)) as any
    }
    playbackRef.current = setTimeout(tick, Math.max(50, 400 / playbackSpeedRef.current)) as any
  }, [candles, secondBars, playbackIdx, showVolume, useSecondPlayback, bucketMs, updateIndicators, stopPlayback])

  useEffect(() => () => { stopPlayback() }, [stopPlayback])

  const handlePlayPause = () => {
    if (isPlaying) { stopPlayback(); return }
    if (useSecondPlayback) {
      if (playbackIdx >= secondBars.length) setPlaybackIdx(0)
    } else {
      if (playbackIdx >= candles.length) setPlaybackIdx(0)
    }
    startPlayback()
  }

  const handleReset = () => {
    stopPlayback()
    setPlaybackIdx(useSecondPlayback ? secondBars.length : candles.length)
    renderFull(candles)
  }

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = Number(e.target.value)
    stopPlayback()
    setPlaybackIdx(idx)
    if (useSecondPlayback) {
      const state = buildSecondPlaybackState(secondBars, idx, bucketMs, candles)
      candleSeriesRef.current?.setData(
        state.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
      )
      updateIndicators(state)
    } else {
      const sl = candles.slice(0, idx)
      if (sl.length) {
        candleSeriesRef.current?.setData(
          sl.map(c => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
        )
        updateIndicators(sl)
      }
    }
  }

  const total    = useSecondPlayback ? secondBars.length : candles.length
  const progress = total > 0 ? Math.min(playbackIdx, total) : 0
  const dark        = isDark()
  const showCandles = chartView !== 'raindrops'
  const showRd      = chartView !== 'candles'

  return (
    <div style={{ marginTop: 16, borderTop: '0.5px solid var(--border)', paddingTop: 12 }}>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
          Replay — {study.symbol}
        </span>
        <button className={styles.chip} onClick={onClose} title="Close replay">✕</button>
      </div>

      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        {/* Frequencies */}
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          {TICK_FREQS.map(f => (
            <button key={f} className={`${styles.chip} ${freq === f ? styles.chipActive : ''}`}
              style={{ fontStyle: 'italic', opacity: freq === f ? 1 : 0.8 }}
              title="Requires Massive/Polygon second-aggregate access"
              onClick={() => { setFreq(f); stopPlayback() }}>{f}</button>
          ))}
          <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />
          {CANDLE_FREQS.map(f => (
            <button key={f} className={`${styles.chip} ${freq === f ? styles.chipActive : ''}`}
              onClick={() => { setFreq(f); stopPlayback() }}>{f}</button>
          ))}
        </div>

        {/* Indicators */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {[
            { label: 'VWAP',   active: showVWAP,   toggle: () => setShowVWAP(v => !v),   color: '#7F77DD' },
            { label: 'SMA 20', active: showSMA20,  toggle: () => setShowSMA20(v => !v),  color: '#378ADD' },
            { label: 'SMA 50', active: showSMA50,  toggle: () => setShowSMA50(v => !v),  color: '#BA7517' },
            { label: 'BB',     active: showBB,     toggle: () => setShowBB(v => !v),     color: '#D85A30' },
            { label: 'Vol',    active: showVolume, toggle: () => setShowVolume(v => !v), color: '#888'    },
          ].map(ind => (
            <button key={ind.label}
              className={`${styles.chip} ${ind.active ? styles.chipActive : ''}`}
              style={ind.active ? { borderColor: ind.color, color: ind.color } : {}}
              onClick={ind.toggle}>{ind.label}</button>
          ))}
        </div>

        <button className={styles.chip} onClick={() => { setForceRefresh(f => !f); stopPlayback() }}>↻</button>
      </div>

      {/* View toggle */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
        <span style={{ fontSize: 11, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 500, marginRight: 2 }}>View</span>
        {(['both', 'candles', 'raindrops'] as ChartView[]).map(v => (
          <button key={v} className={`${styles.chip} ${chartView === v ? styles.chipActive : ''}`}
            onClick={() => setChartView(v)}>
            {v === 'both' ? 'Both' : v === 'candles' ? 'Candles' : 'Raindrops'}
          </button>
        ))}
      </div>

      {isLoading && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>Fetching candles…</div>}
      {error     && <div style={{ fontSize: 12, color: '#D85A30', marginBottom: 6 }}>{(error as any)?.response?.data?.detail ?? (error as Error).message}</div>}

      {/* Candle chart */}
      {showCandles && (
        <div style={{ borderRadius: 8, overflow: 'hidden', marginBottom: 8 }}>
          <div ref={chartContainerRef} />
        </div>
      )}

      {/* Raindrop chart */}
      {showRd && (
        <div style={{ borderRadius: 8, overflow: 'hidden', background: 'var(--bg-primary)', border: '0.5px solid var(--border)', padding: '10px 12px', marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
            <div style={{ display: 'flex', gap: 12 }}>
              {[{ color: '#1D9E75', label: 'Buying pressure' }, { color: '#D85A30', label: 'Selling pressure' }].map(l => (
                <span key={l.label} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-secondary)' }}>
                  <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: l.color, flexShrink: 0 }} />
                  {l.label}
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Bucket</span>
              {BUCKET_OPTIONS.map(s => (
                <button key={s}
                  className={`${styles.chip} ${bucketSeconds === s ? styles.chipActive : ''}`}
                  style={{ padding: '3px 8px', fontSize: 11 }}
                  onClick={() => setBucketSeconds(s)}>{s}s</button>
              ))}
            </div>
          </div>

          {rdLoading && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Fetching tick data…</div>}
          {rdError   && <div style={{ fontSize: 12, color: '#D85A30' }}>{(rdError as any)?.response?.data?.detail ?? (rdError as Error).message}</div>}

          {raindropData?.raindrops?.length > 0 && (
            <RaindropsChart
              raindrops={raindropData.raindrops}
              visibleRange={visibleRange}
              bucketSeconds={bucketSeconds}
              entryTime={null}
              exitTime={null}
              entryPrice={null}
              exitPrice={null}
              isDark={dark}
            />
          )}
          {!rdLoading && !rdError && raindropData?.raindrops?.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)', textAlign: 'center', padding: 24 }}>No tick data in this window</div>
          )}
        </div>
      )}

      {/* Playback controls */}
      {candles.length > 0 && showCandles && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--bg-primary)', border: '0.5px solid var(--border)', borderRadius: 10, flexWrap: 'wrap' }}>
          <button
            style={{ width: 34, height: 34, borderRadius: '50%', border: '0.5px solid var(--border-md)', background: 'var(--bg-secondary)', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
            onClick={handlePlayPause}>{isPlaying ? '⏸' : '▶'}</button>
          <button
            style={{ width: 30, height: 30, borderRadius: '50%', border: '0.5px solid var(--border-md)', background: 'transparent', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, color: 'var(--text-secondary)' }}
            onClick={handleReset} title="Show full chart">⏮</button>
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, minWidth: 100 }}>
            <input
              type="range"
              min={0}
              max={total}
              value={progress}
              onChange={handleScrub}
              style={{ flex: 1, accentColor: '#1D9E75', cursor: 'pointer' }}
            />
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)', minWidth: 36, textAlign: 'right' }}>
              {progress < total ? `${Math.round((progress / total) * 100)}%` : 'Full'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)', marginRight: 2 }}>Speed</span>
            {[0.5, 1, 2, 4, 8].map(s => (
              <button key={s}
                className={`${styles.chip} ${playbackSpeed === s ? styles.chipActive : ''}`}
                style={{ padding: '3px 7px', fontSize: 11 }}
                onClick={() => setPlaybackSpeed(s)}>{s}x</button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
