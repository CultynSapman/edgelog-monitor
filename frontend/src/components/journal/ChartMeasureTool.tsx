import { useEffect, useRef, useCallback } from 'react'
import { IChartApi, ISeriesApi } from 'lightweight-charts'

export interface MeasurePoint {
  time: any
  price: number
}

interface ChartMeasureToolProps {
  startPoint: MeasurePoint
  endPoint: MeasurePoint
  chart: IChartApi | null
  series: ISeriesApi<'Candlestick'> | null
  containerEl: HTMLDivElement
}

export function ChartMeasureTool({ startPoint, endPoint, chart, series, containerEl }: ChartMeasureToolProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const rectRef = useRef<SVGRectElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)

  const updateLayout = useCallback(() => {
    if (!svgRef.current || !rectRef.current || !tooltipRef.current || !chart || !series) return

    const sx = chart.timeScale().timeToCoordinate(startPoint.time as any)
    const sy = series.priceToCoordinate(startPoint.price)
    
    const ex = chart.timeScale().timeToCoordinate(endPoint.time as any)
    const ey = series.priceToCoordinate(endPoint.price)

    if (sx === null || sy === null || ex === null || ey === null) {
      svgRef.current.style.opacity = '0'
      tooltipRef.current.style.opacity = '0'
      requestAnimationFrame(updateLayout)
      return
    }

    svgRef.current.style.opacity = '1'
    tooltipRef.current.style.opacity = '1'

    const x = Math.min(sx, ex)
    const y = Math.min(sy, ey)
    const width = Math.max(Math.abs(ex - sx), 1)
    const height = Math.max(Math.abs(ey - sy), 1)

    // Update rect
    rectRef.current.setAttribute('x', String(x))
    rectRef.current.setAttribute('y', String(y))
    rectRef.current.setAttribute('width', String(width))
    rectRef.current.setAttribute('height', String(height))

    // Determine color based on price direction (start to end)
    const isUp = endPoint.price >= startPoint.price
    const color = isUp ? 'rgba(29, 158, 117, 0.25)' : 'rgba(216, 90, 48, 0.25)'
    const strokeColor = isUp ? '#1D9E75' : '#D85A30'
    
    rectRef.current.style.fill = color
    rectRef.current.style.stroke = strokeColor

    // Position Tooltip beautifully centered
    const tooltipX = x + width / 2
    const tooltipY = y + height / 2
    tooltipRef.current.style.transform = `translate(${tooltipX}px, ${tooltipY}px)`
    
    requestAnimationFrame(updateLayout)
  }, [startPoint.time, startPoint.price, endPoint.time, endPoint.price, chart, series])

  useEffect(() => {
    const frame = requestAnimationFrame(updateLayout)
    const ro = new ResizeObserver(updateLayout)
    ro.observe(containerEl)
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  }, [containerEl, updateLayout])

  const priceDiff = endPoint.price - startPoint.price
  const percentDiff = (priceDiff / startPoint.price) * 100
  const isUp = priceDiff >= 0

  return (
    <>
      <svg
        ref={svgRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 9 }}
      >
        <rect ref={rectRef} strokeWidth="1" />
      </svg>
      
      <div
        ref={tooltipRef}
        style={{
          position: 'absolute',
          top: 0, left: 0,
          background: isUp ? '#1D9E75' : '#D85A30',
          color: 'white',
          padding: '4px 8px',
          borderRadius: 4,
          fontSize: 12,
          fontWeight: 500,
          pointerEvents: 'none',
          whiteSpace: 'nowrap',
          zIndex: 10,
          transform: 'translate(-50%, -50%)',
          boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 2
        }}
      >
        <div>{isUp ? '+' : ''}{percentDiff.toFixed(2)}%</div>
        <div style={{ fontSize: 11, opacity: 0.9 }}>{isUp ? '+' : ''}${priceDiff.toFixed(2)}</div>
      </div>
    </>
  )
}
