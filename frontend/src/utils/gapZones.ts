/**
 * Gap zone detection algorithm.
 *
 * Gap up:   day2.low > day1.close  → zone from day1.close (bottom) to day2.low (top)
 * Gap down: day2.high < day1.close → zone from day2.high (bottom) to day1.close (top)
 *
 * State machine per zone:
 *   unfilled  → support:    bar.low entered zone intraday AND close ≥ original bottom
 *   unfilled  → resistance: bar.high entered zone intraday AND close ≤ original top
 *   support   → reduced:    close falls within zone (top shrinks toward bottom)
 *   resistance→ reduced:    close falls within zone (bottom rises toward top)
 *   any       → filled:     close crosses the fixed boundary (below bottom or above top)
 */

import { Time, ISeriesApi, ITimeScaleApi } from 'lightweight-charts'
import { MinimalCandle, toTime } from './chartMath'

export type GapState = 'unfilled' | 'support' | 'resistance' | 'filled'

export interface GapZone {
  id:        string
  direction: 'up' | 'down'
  state:     GapState
  top:       number      // current top (shrinks for support gaps)
  bottom:    number      // current bottom (rises for resistance gaps)
  startTime: Time        // LWC unix-seconds of the gap day
  endTime:   Time | null // set when the gap is filled
  tested:    boolean     // true once a bar entered the zone intraday
}

function processBar(gap: GapZone, bar: MinimalCandle, barTime: Time): GapZone {
  const g: GapZone = { ...gap }
  if (g.direction === 'up') {
    if (bar.low <= g.top) g.tested = true
    if (bar.close < g.bottom) {
      g.state = 'filled'; g.endTime = barTime
    } else if (bar.close < g.top) {
      g.top = bar.close; g.state = 'support'
    } else if (g.tested && g.state === 'unfilled') {
      g.state = 'support'
    }
  } else {
    if (bar.high >= g.bottom) g.tested = true
    if (bar.close > g.top) {
      g.state = 'filled'; g.endTime = barTime
    } else if (bar.close > g.bottom) {
      g.bottom = bar.close; g.state = 'resistance'
    } else if (g.tested && g.state === 'unfilled') {
      g.state = 'resistance'
    }
  }
  return g
}

export function computeGapZones(candles: MinimalCandle[]): GapZone[] {
  const all: GapZone[] = []
  const active: GapZone[] = []

  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1]
    const curr = candles[i]
    const t    = toTime(curr.timestamp)

    // Update all active gaps with the current bar
    const next: GapZone[] = []
    for (const gap of active) {
      const updated = processBar(gap, curr, t)
      const idx = all.findIndex(g => g.id === updated.id)
      if (idx >= 0) all[idx] = updated
      if (updated.state !== 'filled') next.push(updated)
    }
    active.length = 0
    active.push(...next)

    // Detect new gap between prev and curr (0.001 epsilon avoids float noise)
    if (curr.low > prev.close + 0.001) {
      const g: GapZone = {
        id: `${i}u`, direction: 'up', state: 'unfilled',
        top: curr.low, bottom: prev.close,
        startTime: t, endTime: null, tested: false,
      }
      active.push(g); all.push(g)
    } else if (curr.high < prev.close - 0.001) {
      const g: GapZone = {
        id: `${i}d`, direction: 'down', state: 'unfilled',
        top: prev.close, bottom: curr.high,
        startTime: t, endTime: null, tested: false,
      }
      active.push(g); all.push(g)
    }
  }
  return all
}

// ── Rendering ─────────────────────────────────────────────────────────────────

const ZONE_STYLE: Record<GapState, { fill: string; border: string; dash: boolean }> = {
  unfilled:   { fill: 'rgba(156,163,175,0.15)', border: 'rgba(156,163,175,0.55)', dash: false },
  support:    { fill: 'rgba(29,158,117,0.18)',  border: 'rgba(29,158,117,0.75)',  dash: false },
  resistance: { fill: 'rgba(216,90,48,0.18)',   border: 'rgba(216,90,48,0.75)',   dash: false },
  filled:     { fill: 'rgba(156,163,175,0.05)', border: 'rgba(156,163,175,0.18)', dash: true  },
}

/**
 * Call this inside a RAF loop to draw gap zones onto an SVG overlay.
 *
 * @param zones       Current gap zone array (from computeGapZones)
 * @param ts          chart.timeScale()
 * @param ps          candlestickSeries (for priceToCoordinate)
 * @param svg         The SVG overlay element
 * @param elsMap      Persistent map of gap id → [rect, topLine, botLine] elements
 * @param showFilled  Whether to draw filled (historical) zones
 * @param w           Chart pixel width
 * @param h           Chart pixel height
 * @param maxY        Lower Y boundary for gap zones — pass h * (1 - bottomMargin) when a
 *                    lower pane (volume, RSI…) is active so gaps don't bleed into it.
 *                    Defaults to h (full chart height).
 */
export function drawGapZones(
  zones:      GapZone[],
  ts:         ITimeScaleApi<Time>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ps:         ISeriesApi<any>,
  svg:        SVGSVGElement,
  elsMap:     Map<string, SVGElement[]>,
  showFilled: boolean,
  w:          number,
  h:          number,
  maxY:       number = h,
): void {
  const toDraw   = showFilled ? zones : zones.filter(z => z.state !== 'filled')
  const activeIds = new Set(toDraw.map(z => z.id))

  // Remove SVG elements for zones that are no longer drawn
  elsMap.forEach((els, id) => {
    if (!activeIds.has(id)) {
      els.forEach(e => e.remove())
      elsMap.delete(id)
    }
  })

  for (const gap of toDraw) {
    // Create elements on first encounter
    let els = elsMap.get(gap.id)
    if (!els) {
      const rect    = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      const topLine = document.createElementNS('http://www.w3.org/2000/svg', 'line')
      const botLine = document.createElementNS('http://www.w3.org/2000/svg', 'line')
      svg.appendChild(rect)
      svg.appendChild(topLine)
      svg.appendChild(botLine)
      els = [rect, topLine, botLine]
      elsMap.set(gap.id, els)
    }
    const [rect, topLine, botLine] = els as [SVGRectElement, SVGLineElement, SVGLineElement]

    const hide = () => {
      rect.style.display = topLine.style.display = botLine.style.display = 'none'
    }

    // ── X ──────────────────────────────────────────────────────────────────
    const x1raw = ts.timeToCoordinate(gap.startTime)
    const x1    = x1raw !== null ? Math.max(0, x1raw as number) : 0

    let x2: number
    if (gap.endTime !== null) {
      const ex = ts.timeToCoordinate(gap.endTime)
      x2 = ex !== null ? Math.min(w, ex as number) : w
    } else {
      x2 = w
    }

    if (x1 >= w || x2 <= 0 || x2 <= x1) { hide(); continue }

    // ── Y ──────────────────────────────────────────────────────────────────
    const yTopRaw = ps.priceToCoordinate(gap.top)
    const yBotRaw = ps.priceToCoordinate(gap.bottom)
    if (yTopRaw === null || yBotRaw === null) { hide(); continue }

    const yT = yTopRaw as number
    const yB = Math.min(yBotRaw as number, maxY)   // clamp: don't bleed into lower pane
    if ((yT < 0 && yB < 0) || yT > maxY) { hide(); continue }

    const rx = x1
    const rw = Math.max(x2 - x1, 1)
    const ry = Math.min(yT, yB)
    const rh = Math.max(Math.abs(yB - yT), 1)

    const { fill, border, dash } = ZONE_STYLE[gap.state]
    const dashAttr = dash ? '4 3' : null

    rect.style.display = topLine.style.display = botLine.style.display = ''

    rect.setAttribute('x', String(rx));    rect.setAttribute('y', String(ry))
    rect.setAttribute('width', String(rw)); rect.setAttribute('height', String(rh))
    rect.setAttribute('fill', fill)

    topLine.setAttribute('x1', String(rx)); topLine.setAttribute('x2', String(rx + rw))
    topLine.setAttribute('y1', String(ry));  topLine.setAttribute('y2', String(ry))
    topLine.setAttribute('stroke', border);  topLine.setAttribute('stroke-width', '1')
    dashAttr ? topLine.setAttribute('stroke-dasharray', dashAttr) : topLine.removeAttribute('stroke-dasharray')

    botLine.setAttribute('x1', String(rx)); botLine.setAttribute('x2', String(rx + rw))
    botLine.setAttribute('y1', String(ry + rh)); botLine.setAttribute('y2', String(ry + rh))
    botLine.setAttribute('stroke', border);      botLine.setAttribute('stroke-width', '1')
    dashAttr ? botLine.setAttribute('stroke-dasharray', dashAttr) : botLine.removeAttribute('stroke-dasharray')
  }
}
