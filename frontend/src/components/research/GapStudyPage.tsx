import { useEffect, useRef, useState, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createChart, CrosshairMode, IChartApi, ISeriesApi, Time } from 'lightweight-charts'
import { subDays, format } from 'date-fns'
import { useAppStore } from '../../store/appStore'
import { getResearchCandles } from '../../services/api'
import { MinimalCandle, toTime } from '../../utils/chartMath'
import { GapZone, computeGapZones, drawGapZones } from '../../utils/gapZones'
import styles from './GapStudyPage.module.css'

export default function GapStudyPage() {
  const theme = useAppStore(s => s.theme)

  const [symbol,     setSymbol]     = useState('SPY')
  const [input,      setInput]      = useState('SPY')
  const [showFilled, setShowFilled] = useState(false)
  const [stats, setStats] = useState({ support: 0, resistance: 0, unfilled: 0, filled: 0 })

  const chartWrapRef  = useRef<HTMLDivElement>(null)
  const chartRef      = useRef<IChartApi | null>(null)
  const seriesRef     = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const svgRef        = useRef<SVGSVGElement | null>(null)
  const rafRef        = useRef<number>(0)
  const gapZonesRef   = useRef<GapZone[]>([])
  const gapElsRef     = useRef<Map<string, SVGElement[]>>(new Map())
  const showFilledRef = useRef(false)

  useEffect(() => { showFilledRef.current = showFilled }, [showFilled])

  const to   = format(new Date(), 'yyyy-MM-dd')
  const from = format(subDays(new Date(), 365 * 3), 'yyyy-MM-dd')

  const { data: candlesData, isLoading } = useQuery({
    queryKey: ['gap-candles', symbol],
    queryFn:  () => getResearchCandles(symbol, 'daily', from, to),
    enabled:  !!symbol,
    staleTime: 60_000,
  })

  // Compute gap zones when candles arrive
  useEffect(() => {
    if (!candlesData?.candles?.length) {
      gapZonesRef.current = []
      setStats({ support: 0, resistance: 0, unfilled: 0, filled: 0 })
      return
    }
    const zones = computeGapZones(candlesData.candles)
    gapZonesRef.current = zones
    const active = zones.filter(g => g.state !== 'filled')
    setStats({
      support:    active.filter(g => g.state === 'support').length,
      resistance: active.filter(g => g.state === 'resistance').length,
      unfilled:   active.filter(g => g.state === 'unfilled').length,
      filled:     zones.filter(g => g.state === 'filled').length,
    })
  }, [candlesData])

  const isDark = useCallback(() => {
    if (theme === 'dark') return true
    if (theme === 'light') return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }, [theme])

  // Create/recreate chart on symbol or theme change
  useEffect(() => {
    const wrap = chartWrapRef.current
    if (!wrap) return

    cancelAnimationFrame(rafRef.current)
    chartRef.current?.remove()
    chartRef.current = null
    svgRef.current?.remove()
    svgRef.current = null
    gapElsRef.current.forEach(els => els.forEach(e => e.remove()))
    gapElsRef.current.clear()

    const dark = isDark()
    const h = Math.max(400, wrap.clientHeight || window.innerHeight - 100)

    const chart = createChart(wrap, {
      width:  wrap.clientWidth,
      height: h,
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
      timeScale: { borderColor: dark ? '#374151' : '#e5e7eb', timeVisible: false },
    })

    const series = chart.addCandlestickSeries({
      upColor: '#1D9E75', downColor: '#D85A30',
      borderUpColor: '#1D9E75', borderDownColor: '#D85A30',
      wickUpColor:   '#1D9E75', wickDownColor:   '#D85A30',
    })

    chartRef.current  = chart
    seriesRef.current = series

    // SVG overlay
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:3'
    svg.setAttribute('width', '100%')
    svg.setAttribute('height', String(h))
    wrap.style.position = 'relative'
    wrap.appendChild(svg)
    svgRef.current = svg

    // RAF loop
    function rafLoop() {
      rafRef.current = requestAnimationFrame(rafLoop)
      const c = chartRef.current
      const s = svgRef.current
      if (!c || !s || !seriesRef.current) return
      const w      = wrap!.clientWidth
      const chartH = Math.max(400, wrap!.clientHeight || h)
      drawGapZones(
        gapZonesRef.current,
        c.timeScale(), seriesRef.current,
        s, gapElsRef.current,
        showFilledRef.current, w, chartH,
      )
    }
    rafLoop()

    const ro = new ResizeObserver(() => {
      if (!chartRef.current) return
      chartRef.current.applyOptions({ width: wrap.clientWidth, height: Math.max(400, wrap.clientHeight) })
      svgRef.current?.setAttribute('height', String(Math.max(400, wrap.clientHeight)))
    })
    ro.observe(wrap)

    return () => {
      cancelAnimationFrame(rafRef.current)
      ro.disconnect()
      chartRef.current?.remove()
      chartRef.current = null
    }
  }, [symbol, theme, isDark]) // eslint-disable-line react-hooks/exhaustive-deps

  // Feed candle data into chart
  useEffect(() => {
    if (!seriesRef.current || !candlesData?.candles?.length) return
    seriesRef.current.setData(
      candlesData.candles.map((c: MinimalCandle) => ({
        time: toTime(c.timestamp),
        open: c.open, high: c.high, low: c.low, close: c.close,
      }))
    )
    chartRef.current?.timeScale().fitContent()
  }, [candlesData])

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const t = input.trim().toUpperCase()
    if (t) setSymbol(t)
  }

  return (
    <div className={styles.page}>
      <div className={styles.toolbar}>
        <form onSubmit={handleSubmit} className={styles.symbolForm}>
          <input
            className={styles.symbolInput}
            value={input}
            onChange={e => setInput(e.target.value.toUpperCase())}
            placeholder="Symbol"
            spellCheck={false}
            autoComplete="off"
          />
          <button type="submit" className={styles.goBtn}>Go</button>
        </form>

        <div className={styles.legend}>
          <span className={styles.legendItem}>
            <span className={styles.legendBox} style={{ background: 'rgba(156,163,175,0.3)', border: '1px solid rgba(156,163,175,0.55)' }} />
            <span style={{ color: 'var(--text-secondary)' }}>Gap</span>
            <span className={styles.legendCount}>{stats.unfilled}</span>
          </span>
          <span className={styles.legendItem}>
            <span className={styles.legendBox} style={{ background: 'rgba(29,158,117,0.25)', border: '1px solid rgba(29,158,117,0.75)' }} />
            <span style={{ color: '#1D9E75' }}>Support</span>
            <span className={styles.legendCount}>{stats.support}</span>
          </span>
          <span className={styles.legendItem}>
            <span className={styles.legendBox} style={{ background: 'rgba(216,90,48,0.25)', border: '1px solid rgba(216,90,48,0.75)' }} />
            <span style={{ color: '#D85A30' }}>Resistance</span>
            <span className={styles.legendCount}>{stats.resistance}</span>
          </span>
        </div>

        <button
          className={`${styles.toggleBtn} ${showFilled ? styles.toggleActive : ''}`}
          onClick={() => setShowFilled(v => !v)}
        >
          Show filled ({stats.filled})
        </button>

        {isLoading && <span className={styles.loading}>Loading…</span>}
      </div>

      <div ref={chartWrapRef} className={styles.chartWrap} />
    </div>
  )
}
