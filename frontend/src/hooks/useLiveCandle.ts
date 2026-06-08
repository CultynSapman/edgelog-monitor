import { useEffect, useRef } from 'react'
import type { ISeriesApi } from 'lightweight-charts'
import { toTime } from '../utils/chartMath'

// Bar interval (seconds) per frequency. Daily/weekly are absent → live disabled.
const BUCKET: Record<string, number> = {
  '1s': 1, '5s': 5, '15s': 15, '30s': 30,
  '1min': 60, '5min': 300, '15min': 900, '30min': 1800,
  '1H': 3600, '4H': 14400,
}

interface Opts {
  symbol: string | null
  frequency: string
  enabled: boolean
  seriesRef: React.MutableRefObject<ISeriesApi<'Candlestick'> | null>
}

interface Bar { time: number; open: number; high: number; low: number; close: number }

/**
 * Subscribes to the backend Finnhub trade stream and folds live trades into the
 * right-edge forming candle via lightweight-charts' `series.update()`. Historical
 * bars come from the candle assembler; this only animates the current bar.
 *
 * Trade timestamps (true epoch) are funneled through the same `toTime()` the chart
 * uses for history (ET-wall-clock-as-UTC) so the live bar lands on the right axis slot.
 */
export function useLiveCandle({ symbol, frequency, enabled, seriesRef }: Opts) {
  const barRef = useRef<Bar | null>(null)

  useEffect(() => {
    const bucket = BUCKET[frequency]
    if (!enabled || !symbol || !bucket) return

    const base = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/^http/, 'ws')
    let closed = false
    let ws: WebSocket
    try {
      ws = new WebSocket(`${base}/api/intelligence/stream`)
    } catch {
      return
    }
    barRef.current = null

    ws.onopen = () => {
      if (!closed) {
        try { ws.send(JSON.stringify({ action: 'subscribe', symbol })) } catch { /* noop */ }
      }
    }

    ws.onmessage = (ev) => {
      let msg: any
      try { msg = JSON.parse(ev.data) } catch { return }
      if (!msg || msg.symbol !== symbol || msg.price == null) return
      const series = seriesRef.current
      if (!series) return

      // Tradier emits last-trade *snapshots* whose price is live but whose timestamp can be
      // a prior session's print (esp. pre/post-market). Bucketing a current price by a stale
      // timestamp would target a bar hours in the past (which series.update() rejects), so the
      // live bar wouldn't animate. Fold trades whose timestamp is stale/future (>2min skew)
      // into the current bar at "now"; keep accurate in-session timestamps as-is.
      const rawTs = Number(msg.timestamp)
      const nowMs = Date.now()
      const tsMs = Number.isFinite(rawTs) && rawTs <= nowMs + 5_000 && nowMs - rawTs < 120_000 ? rawTs : nowMs
      const t = Number(toTime(new Date(tsMs).toISOString()))
      const start = Math.floor(t / bucket) * bucket
      const p = Number(msg.price)
      const cur = barRef.current

      if (!cur || start > cur.time) {
        barRef.current = { time: start, open: p, high: p, low: p, close: p }
      } else if (start === cur.time) {
        cur.high = Math.max(cur.high, p)
        cur.low = Math.min(cur.low, p)
        cur.close = p
      } else {
        return // trade older than the current forming bar — ignore
      }

      const b = barRef.current!
      try {
        series.update({ time: b.time as any, open: b.open, high: b.high, low: b.low, close: b.close })
      } catch { /* time < last bar (e.g. just after a history reload) — ignore */ }
    }

    ws.onerror = () => { /* degrade silently to gap-filled bars */ }

    return () => {
      closed = true
      try { ws.send(JSON.stringify({ action: 'unsubscribe', symbol })) } catch { /* noop */ }
      try { ws.close() } catch { /* noop */ }
      barRef.current = null
    }
  }, [symbol, frequency, enabled, seriesRef])
}
