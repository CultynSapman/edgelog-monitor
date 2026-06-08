import { useEffect, useRef } from 'react'

export interface Raindrop {
  timestamp: string
  high: number
  low: number
  first_half_vwap: number
  second_half_vwap: number
  volume: number
  pressure: 'buy' | 'sell' | 'neutral'
}

export interface VisibleRange {
  from: number  // Unix seconds
  to: number    // Unix seconds
}

interface Props {
  raindrops: Raindrop[]
  visibleRange: VisibleRange | null
  bucketSeconds: number
  entryTime?: string | null
  exitTime?: string | null
  entryPrice?: number | null
  exitPrice?: number | null
  side?: string | null
  isDark: boolean
}

const GREEN   = '#1D9E75'
const RED     = '#D85A30'
const NEUTRAL = '#888888'
const HEIGHT  = 200

// Padding matched to Lightweight Charts' default layout (price scale ~65px right)
const PAD = { top: 8, right: 65, bottom: 24, left: 65 }

export default function RaindropsChart({
  raindrops, visibleRange, bucketSeconds,
  entryTime, exitTime, entryPrice, exitPrice, isDark,
}: Props) {
  const svgRef       = useRef<SVGSVGElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const svg = svgRef.current
    const container = containerRef.current
    if (!svg || !container || !visibleRange || raindrops.length === 0) {
      if (svg) svg.innerHTML = ''
      return
    }

    const width = container.clientWidth
    const innerW = width - PAD.left - PAD.right
    const innerH = HEIGHT - PAD.top - PAD.bottom

    const { from: vFrom, to: vTo } = visibleRange
    const timeSpan = vTo - vFrom
    if (timeSpan <= 0) return

    // Filter to visible + one bucket of padding on each side
    const visible = raindrops.filter(r => {
      const ts = new Date(r.timestamp).getTime() / 1000
      return ts >= vFrom - bucketSeconds && ts <= vTo + bucketSeconds
    })
    if (visible.length === 0) {
      svg.innerHTML = ''
      return
    }

    // Price bounds
    const allPrices = visible.flatMap(r => [r.high, r.low, r.first_half_vwap, r.second_half_vwap])
    let pMin = Math.min(...allPrices)
    let pMax = Math.max(...allPrices)
    const pPad = (pMax - pMin) * 0.15 || 0.5
    pMin -= pPad
    pMax += pPad
    const pRange = pMax - pMin

    const xOf = (tSec: number) => PAD.left + ((tSec - vFrom) / timeSpan) * innerW
    const yOf = (price: number) => PAD.top  + (1 - (price - pMin) / pRange) * innerH

    const barW = Math.max(2, (bucketSeconds / timeSpan) * innerW * 0.7)

    const textColor = isDark ? '#9e9e99' : '#6b6b67'
    const gridColor = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)'

    let html = ''

    // Grid lines + Y-axis labels
    const numGridLines = 4
    for (let i = 0; i <= numGridLines; i++) {
      const price = pMin + pRange * (i / numGridLines)
      const y = yOf(price)
      html += `<line x1="${PAD.left}" y1="${y.toFixed(1)}" x2="${width - PAD.right}" y2="${y.toFixed(1)}" stroke="${gridColor}" stroke-width="1"/>`
      html += `<text x="${PAD.left - 4}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="${textColor}">${price.toFixed(2)}</text>`
    }

    // Raindrop bars
    for (const rd of visible) {
      const tSec = new Date(rd.timestamp).getTime() / 1000
      const cx = xOf(tSec + bucketSeconds / 2)

      // Skip bars outside the visible area
      if (cx < PAD.left - barW || cx > width - PAD.right + barW) continue

      const color = rd.pressure === 'buy' ? GREEN : rd.pressure === 'sell' ? RED : NEUTRAL

      // Wick (high → low)
      const wickTop    = yOf(rd.high).toFixed(1)
      const wickBottom = yOf(rd.low).toFixed(1)
      html += `<line x1="${cx.toFixed(1)}" y1="${wickTop}" x2="${cx.toFixed(1)}" y2="${wickBottom}" stroke="${color}" stroke-width="1" opacity="0.6"/>`

      // Body ellipse (first_half_vwap ↔ second_half_vwap)
      const bodyTop    = yOf(Math.max(rd.first_half_vwap, rd.second_half_vwap))
      const bodyBottom = yOf(Math.min(rd.first_half_vwap, rd.second_half_vwap))
      const ry = Math.max(1, (bodyBottom - bodyTop) / 2)
      const bodyCy = ((bodyTop + bodyBottom) / 2).toFixed(1)
      html += `<ellipse cx="${cx.toFixed(1)}" cy="${bodyCy}" rx="${(barW / 2).toFixed(1)}" ry="${ry.toFixed(1)}" fill="${color}" opacity="0.88"/>`
    }

    // Entry marker (dashed vertical line)
    if (entryTime && entryPrice != null) {
      const ex = xOf(new Date(entryTime).getTime() / 1000)
      if (ex >= PAD.left && ex <= width - PAD.right) {
        html += `<line x1="${ex.toFixed(1)}" y1="${PAD.top}" x2="${ex.toFixed(1)}" y2="${HEIGHT - PAD.bottom}" stroke="${GREEN}" stroke-width="1.5" stroke-dasharray="4,3" opacity="0.8"/>`
        html += `<text x="${(ex + 4).toFixed(1)}" y="${PAD.top + 12}" font-size="10" fill="${GREEN}">Entry</text>`
      }
    }

    // Exit marker
    if (exitTime && exitPrice != null) {
      const ex = xOf(new Date(exitTime).getTime() / 1000)
      if (ex >= PAD.left && ex <= width - PAD.right) {
        const pnlColor = exitPrice >= (entryPrice ?? 0) ? GREEN : RED
        html += `<line x1="${ex.toFixed(1)}" y1="${PAD.top}" x2="${ex.toFixed(1)}" y2="${HEIGHT - PAD.bottom}" stroke="${pnlColor}" stroke-width="1.5" stroke-dasharray="4,3" opacity="0.8"/>`
        html += `<text x="${(ex + 4).toFixed(1)}" y="${PAD.top + 12}" font-size="10" fill="${pnlColor}">Exit</text>`
      }
    }

    svg.setAttribute('width',  String(width))
    svg.setAttribute('height', String(HEIGHT))
    svg.innerHTML = html
  }, [raindrops, visibleRange, bucketSeconds, entryTime, exitTime, entryPrice, exitPrice, isDark])

  return (
    <div ref={containerRef} style={{ width: '100%' }}>
      <svg ref={svgRef} style={{ display: 'block', width: '100%', height: HEIGHT }} />
    </div>
  )
}
