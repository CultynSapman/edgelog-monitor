import { useEffect, useRef, useState, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  createChart, CrosshairMode, IChartApi, ISeriesApi,
  CandlestickData, Time, LineData
} from 'lightweight-charts'
import { getReplayData, getRaindropData, getTrades } from '../../services/api'
import { useAppStore } from '../../store/appStore'
import styles from './ReplayPage.module.css'
import { format, parseISO } from 'date-fns'
import { calcSMA, calcVWAP, calcBollinger, MinimalCandle } from '../../utils/chartMath'
import RaindropsChart, { VisibleRange } from './RaindropsChart'

const CANDLE_FREQUENCIES  = ['1min', '5min', '15min'] as const
const TICK_FREQUENCIES    = ['5sec', '10sec', '30sec'] as const
const ALL_FREQUENCIES     = [...TICK_FREQUENCIES, ...CANDLE_FREQUENCIES] as const
type Freq = typeof ALL_FREQUENCIES[number]

const BUCKET_OPTIONS = [5, 10, 15, 30, 60] as const
type BucketSec = typeof BUCKET_OPTIONS[number]

type ChartView = 'both' | 'candles' | 'raindrops'

type Candle = MinimalCandle

export default function ReplayPage() {
  const { selectedTradeId, setSelectedTradeId } = useAppStore()
  const theme = useAppStore(s => s.theme)

  // ── Candle chart state ────────────────────────────────────────────────────
  const [freq, setFreq]               = useState<Freq>('1min')
  const [forceRefresh, setForceRefresh]       = useState(false)
  const [cacheSubMinute, setCacheSubMinute]   = useState(false)
  const [showSMA20, setShowSMA20]     = useState(false)
  const [showSMA50, setShowSMA50]     = useState(false)
  const [showVWAP, setShowVWAP]       = useState(true)
  const [showBB, setShowBB]           = useState(false)
  const [showVolume, setShowVolume]   = useState(true)
  const [isPlaying, setIsPlaying]     = useState(false)
  const [playbackIdx, setPlaybackIdx] = useState(0)
  const [playbackSpeed, setPlaybackSpeed] = useState(1)

  // ── View / raindrop state ─────────────────────────────────────────────────
  const [chartView, setChartView]       = useState<ChartView>('both')
  const [bucketSeconds, setBucketSeconds] = useState<BucketSec>(30)
  const [visibleRange, setVisibleRange] = useState<VisibleRange | null>(null)

  // ── Chart refs ────────────────────────────────────────────────────────────
  const playbackRef         = useRef<ReturnType<typeof setInterval> | null>(null)
  const chartRef            = useRef<IChartApi | null>(null)
  const candleSeriesRef     = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeSeriesRef     = useRef<ISeriesApi<'Histogram'> | null>(null)
  const indicatorSeriesRef  = useRef<ISeriesApi<'Line'>[]>([])
  const chartContainerRef   = useRef<HTMLDivElement>(null)

  // ── Queries ───────────────────────────────────────────────────────────────
  const { data: tradesData } = useQuery({ queryKey: ['trades-list'], queryFn: () => getTrades({ page_size: 100 }) })

  const { data: replayData, isLoading, error } = useQuery({
    queryKey: ['replay', selectedTradeId, freq, forceRefresh],
    queryFn:  () => getReplayData(selectedTradeId!, freq, forceRefresh, cacheSubMinute),
    enabled:  !!selectedTradeId,
  })

  const { data: raindropData, isLoading: raindropLoading, error: raindropError } = useQuery({
    queryKey: ['raindrops', selectedTradeId, bucketSeconds],
    queryFn:  () => getRaindropData(selectedTradeId!, bucketSeconds),
    enabled:  !!selectedTradeId && chartView !== 'candles',
  })

  const candles: Candle[] = replayData?.candles ?? []

  // ── Theme helper ──────────────────────────────────────────────────────────
  const isDark = useCallback(() => {
    if (theme === 'dark')   return true
    if (theme === 'light')  return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }, [theme])

  // ── Chart initialisation ──────────────────────────────────────────────────
  useEffect(() => {
    if (!chartContainerRef.current) return
    const dark = isDark()
    const chart = createChart(chartContainerRef.current, {
      width:     chartContainerRef.current.clientWidth,
      height:    380,
      crosshair: { mode: CrosshairMode.Normal },
      layout: {
        background:  { color: 'transparent' },
        textColor:   dark ? '#9e9e99' : '#6b6b67',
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

    chartRef.current         = chart
    candleSeriesRef.current  = cs
    volumeSeriesRef.current  = vs

    // Sync visible range → raindrop chart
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
      indicatorSeriesRef.current = []
    }
  }, [])

  // ── Theme sync ────────────────────────────────────────────────────────────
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

  // ── Full render ───────────────────────────────────────────────────────────
  const toTime = (ts: string): Time => {
    const d = new Date(ts)
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    })
    const p = Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]))
    const utc = `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}:${p.second}Z`
    return (new Date(utc).getTime() / 1000) as Time
  }

  const renderFull = useCallback((candleSet: Candle[]) => {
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

    indicatorSeriesRef.current.forEach(s => { try { chartRef.current?.removeSeries(s) } catch {} })
    indicatorSeriesRef.current = []

    const addLine = (data: LineData[], color: string, width = 1) => {
      const s = chartRef.current!.addLineSeries({
        color, lineWidth: width as 1|2|3|4,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      })
      s.setData(data)
      indicatorSeriesRef.current.push(s)
    }

    if (showVWAP)                         addLine(calcVWAP(candleSet), '#7F77DD', 2)
    if (showSMA20 && candleSet.length >= 20) addLine(calcSMA(candleSet, 20), '#378ADD')
    if (showSMA50 && candleSet.length >= 50) addLine(calcSMA(candleSet, 50), '#BA7517')
    if (showBB    && candleSet.length >= 20) {
      const { upper, mid, lower } = calcBollinger(candleSet)
      addLine(upper, 'rgba(216,90,48,0.5)')
      addLine(mid,   'rgba(216,90,48,0.35)')
      addLine(lower, 'rgba(216,90,48,0.5)')
    }

    const markers: any[] = []
    if (replayData?.entry_time)
      markers.push({
        time: toTime(replayData.entry_time),
        position: replayData.side === 'long' ? 'belowBar' : 'aboveBar',
        color: '#1D9E75', shape: replayData.side === 'long' ? 'arrowUp' : 'arrowDown',
        text: `Entry $${replayData.entry_price}`,
      })
    if (replayData?.exit_time) {
      const pnl = replayData.exit_price != null
        ? (replayData.exit_price - replayData.entry_price) * (replayData.side === 'long' ? 1 : -1)
        : 0
      markers.push({
        time: toTime(replayData.exit_time),
        position: replayData.side === 'long' ? 'aboveBar' : 'belowBar',
        color: pnl >= 0 ? '#1D9E75' : '#D85A30',
        shape: replayData.side === 'long' ? 'arrowDown' : 'arrowUp',
        text: `Exit $${replayData.exit_price}`,
      })
    }
    candleSeriesRef.current.setMarkers(markers)
    chartRef.current.timeScale().fitContent()
  }, [replayData, showVWAP, showSMA20, showSMA50, showBB, showVolume])

  useEffect(() => {
    if (!replayData || !candles.length) return
    setIsPlaying(false)
    setPlaybackIdx(candles.length)
    if (playbackRef.current) clearInterval(playbackRef.current)
    renderFull(candles)
  }, [replayData, showVWAP, showSMA20, showSMA50, showBB, showVolume])

  // ── Playback ──────────────────────────────────────────────────────────────
  const stopPlayback = useCallback(() => {
    if (playbackRef.current) clearInterval(playbackRef.current)
    playbackRef.current = null
    setIsPlaying(false)
  }, [])

  const startPlayback = useCallback(() => {
    if (!candleSeriesRef.current || candles.length === 0) return
    setIsPlaying(true)
    let idx = playbackIdx >= candles.length ? 1 : playbackIdx
    playbackRef.current = setInterval(() => {
      idx++
      setPlaybackIdx(idx)
      const sl = candles.slice(0, idx)
      candleSeriesRef.current?.setData(sl.map(c => ({
        time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close,
      })))
      if (volumeSeriesRef.current && showVolume)
        volumeSeriesRef.current.setData(sl.map(c => ({
          time: toTime(c.timestamp), value: c.volume,
          color: c.close >= c.open ? 'rgba(29,158,117,0.4)' : 'rgba(216,90,48,0.4)',
        })))
      if (idx >= candles.length) stopPlayback()
    }, Math.max(50, 400 / playbackSpeed))
  }, [candles, playbackIdx, playbackSpeed, showVolume, stopPlayback])

  useEffect(() => () => stopPlayback(), [stopPlayback])

  const handlePlayPause = () => {
    if (isPlaying) { stopPlayback(); return }
    if (playbackIdx >= candles.length) setPlaybackIdx(0)
    startPlayback()
  }
  const handleReset = () => { stopPlayback(); setPlaybackIdx(candles.length); renderFull(candles) }

  const trades  = tradesData?.trades ?? []
  const progress = candles.length > 0 ? Math.round((playbackIdx / candles.length) * 100) : 0
  const dark     = isDark()

  const showCandles   = chartView !== 'raindrops'
  const showRaindrops = chartView !== 'candles'

  return (
    <div className={styles.page}>
      {/* ── Sidebar ── */}
      <div className={styles.sidebar}>
        <div className={styles.sidebarTitle}>Select trade</div>
        <div className={styles.tradeList}>
          {trades.map((t: { id: string; symbol: string; entry_time: string; net_pnl: number | null }) => (
            <button
              key={t.id}
              className={`${styles.tradeItem} ${selectedTradeId === t.id ? styles.active : ''}`}
              onClick={() => { setSelectedTradeId(t.id); setForceRefresh(false); stopPlayback() }}
            >
              <div className={styles.tradeItemTop}>
                <span className={styles.tradeSymbol}>{t.symbol}</span>
                <span className={`${styles.tradePnl} ${(t.net_pnl ?? 0) >= 0 ? styles.green : styles.red}`}>
                  {t.net_pnl != null ? `${t.net_pnl >= 0 ? '+' : ''}$${Math.abs(t.net_pnl).toFixed(2)}` : '—'}
                </span>
              </div>
              <div className={styles.tradeItemDate}>
                {(() => { try { return format(parseISO(t.entry_time), 'MMM d, yyyy') } catch { return t.entry_time } })()}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* ── Main ── */}
      <div className={styles.main}>
        {!selectedTradeId && <div className={styles.placeholder}>Select a trade to replay it</div>}

        {selectedTradeId && (<>
          {/* Toolbar */}
          <div className={styles.toolbar}>
            <div className={styles.freqGroup}>
              <div className={styles.freqRow}>
                {TICK_FREQUENCIES.map(f => (
                  <button
                    key={f}
                    className={`${styles.chip} ${styles.chipTick} ${freq === f ? styles.chipActive : ''}`}
                    title="Requires Massive/Polygon second-aggregate access"
                    onClick={() => { setFreq(f); stopPlayback() }}
                  >{f}</button>
                ))}
              </div>
              <div className={styles.freqDivider} />
              <div className={styles.freqRow}>
                {CANDLE_FREQUENCIES.map(f => (
                  <button
                    key={f}
                    className={`${styles.chip} ${freq === f ? styles.chipActive : ''}`}
                    onClick={() => { setFreq(f); stopPlayback() }}
                  >{f}</button>
                ))}
              </div>
            </div>

            <div className={styles.indicators}>
              {[
                { label: 'VWAP', active: showVWAP,   toggle: () => setShowVWAP(v => !v),   color: '#7F77DD' },
                { label: 'SMA 20', active: showSMA20, toggle: () => setShowSMA20(v => !v), color: '#378ADD' },
                { label: 'SMA 50', active: showSMA50, toggle: () => setShowSMA50(v => !v), color: '#BA7517' },
                { label: 'BB',     active: showBB,    toggle: () => setShowBB(v => !v),    color: '#D85A30' },
                { label: 'Vol',    active: showVolume, toggle: () => setShowVolume(v => !v), color: '#888' },
              ].map(ind => (
                <button
                  key={ind.label}
                  className={`${styles.chip} ${ind.active ? styles.chipActive : ''}`}
                  style={ind.active ? { borderColor: ind.color, color: ind.color } : {}}
                  onClick={ind.toggle}
                >{ind.label}</button>
              ))}
            </div>
            <button className={styles.refreshBtn} onClick={() => { setForceRefresh(true); stopPlayback() }}>↻ Refresh</button>

            {(TICK_FREQUENCIES as readonly string[]).includes(freq) && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer', userSelect: 'none', marginLeft: 4 }}
                title="Sub-minute data is fetched live each time by default. Enable to persist it to the local DB for offline use.">
                <input type="checkbox" checked={cacheSubMinute} onChange={e => setCacheSubMinute(e.target.checked)} />
                Cache sub-minute
              </label>
            )}
          </div>

          {/* View toggle */}
          <div className={styles.viewToggle}>
            <span className={styles.viewLabel}>View</span>
            {(['both', 'candles', 'raindrops'] as ChartView[]).map(v => (
              <button
                key={v}
                className={`${styles.chip} ${chartView === v ? styles.chipActive : ''}`}
                onClick={() => setChartView(v)}
              >{v === 'both' ? 'Both' : v === 'candles' ? 'Candles' : 'Raindrops'}</button>
            ))}
          </div>

          {/* Loading / error */}
          {isLoading && <div className={styles.loadingBar}>Fetching candle data…</div>}
          {error     && <div className={styles.errorBar}>{(error as Error).message}</div>}

          {/* Candlestick chart */}
          {showCandles && (
            <div className={`card ${styles.chartCard}`}>
              <div ref={chartContainerRef} />
            </div>
          )}

          {/* Raindrop chart */}
          {showRaindrops && (
            <div className={`card ${styles.chartCard}`}>
              <div className={styles.raindropHeader}>
                <div className={styles.raindropLegend}>
                  <span className={styles.legendItem}>
                    <span className={styles.legendDot} style={{ background: '#1D9E75' }} />
                    Buying pressure
                  </span>
                  <span className={styles.legendItem}>
                    <span className={styles.legendDot} style={{ background: '#D85A30' }} />
                    Selling pressure
                  </span>
                </div>
                <div className={styles.bucketRow}>
                  <span className={styles.bucketLabel}>Bucket</span>
                  {BUCKET_OPTIONS.map(s => (
                    <button
                      key={s}
                      className={`${styles.speedBtn} ${bucketSeconds === s ? styles.speedActive : ''}`}
                      onClick={() => setBucketSeconds(s)}
                    >{s}s</button>
                  ))}
                </div>
              </div>

              {raindropLoading && (
                <div className={styles.loadingBar}>Fetching tick data for raindrops…</div>
              )}
              {raindropError && (
                <div className={styles.errorBar}>
                  {(raindropError as any).response?.data?.detail || (raindropError as Error).message}
                </div>
              )}

              {raindropData?.raindrops?.length > 0 && (
                <RaindropsChart
                  raindrops={raindropData.raindrops}
                  visibleRange={visibleRange}
                  bucketSeconds={bucketSeconds}
                  entryTime={raindropData.entry_time}
                  exitTime={raindropData.exit_time}
                  entryPrice={raindropData.entry_price}
                  exitPrice={raindropData.exit_price}
                  side={raindropData.side}
                  isDark={dark}
                />
              )}

              {!raindropLoading && !raindropError && raindropData && raindropData.raindrops?.length === 0 && (
                <div className={styles.emptyRaindrops}>No tick data in this window</div>
              )}
            </div>
          )}

          {/* Playback bar */}
          {candles.length > 0 && showCandles && (
            <div className={styles.playbackBar}>
              <button className={styles.playBtn} onClick={handlePlayPause}>{isPlaying ? '⏸' : '▶'}</button>
              <button className={styles.resetBtn} onClick={handleReset} title="Show full trade">⏮</button>
              <div className={styles.progressWrap}>
                <div className={styles.progressTrack}>
                  <div className={styles.progressFill} style={{ width: `${progress}%` }} />
                </div>
                <span className={styles.progressLabel}>
                  {playbackIdx < candles.length
                    ? (() => { try { return format(parseISO(candles[Math.max(0, playbackIdx - 1)]?.timestamp ?? ''), 'HH:mm') } catch { return '' } })()
                    : 'Full view'}
                </span>
              </div>
              <div className={styles.speedRow}>
                <span className={styles.speedLabel}>Speed</span>
                {[0.5, 1, 2, 4, 8].map(s => (
                  <button
                    key={s}
                    className={`${styles.speedBtn} ${playbackSpeed === s ? styles.speedActive : ''}`}
                    onClick={() => setPlaybackSpeed(s)}
                  >{s}x</button>
                ))}
              </div>
            </div>
          )}

          {/* Stats */}
          {replayData && (
            <div className={styles.statsRow}>
              {[
                { label: 'Entry',   value: `$${replayData.entry_price}` },
                { label: 'Exit',    value: replayData.exit_price ? `$${replayData.exit_price}` : '—' },
                { label: 'Candles', value: String(candles.length) },
                { label: 'Source',  value: replayData.source },
                ...(raindropData ? [{ label: 'Ticks', value: String(raindropData.tick_count) }] : []),
              ].map(s => (
                <div key={s.label} className={styles.stat}>
                  <span className={styles.statLabel}>{s.label}</span>
                  <span className={styles.statValue}>{s.value}</span>
                </div>
              ))}
              <div className={styles.stat}>
                <span className={styles.statLabel}>Side</span>
                <span className={`badge ${replayData.side === 'long' ? 'badge-green' : 'badge-red'}`}>
                  {replayData.side}
                </span>
              </div>
            </div>
          )}
        </>)}
      </div>
    </div>
  )
}
