import { useEffect, useRef, useState, useCallback } from 'react'
import styles from './ChartStudyPage.module.css'

import { IChartApi, ISeriesApi } from 'lightweight-charts'

export type AnnotationType = 'note' | 'target_line' | 'trade'

export interface AnnotationItem {
  id: string
  type?: AnnotationType // Missing type implies 'note'
  // Used for perfect data-point tracking during zoom/pan
  anchorTime?: any
  anchorPrice?: number
  // Used as fallback layout calculation
  anchorRatioX?: number
  anchorRatioY?: number
  bubbleOffsetX?: number
  bubbleOffsetY?: number
  text?: string

  // target_line fields
  targetPrice?: number
  color?: string         // line color, default '#D85A30'
  lineWidth?: 1 | 2 | 3 | 4 // default 1
  showInReplay?: boolean // whether to render this line on the replay chart

  // trade fields
  side?: 'buy' | 'sell'
  quantity?: number
}

interface ChartCommentProps {
  note: AnnotationItem
  chart: IChartApi | null
  series: ISeriesApi<'Candlestick'> | null
  containerEl: HTMLDivElement
  isAddingNote: boolean
  onUpdate: (id: string, updates: Partial<AnnotationItem>) => void
  onDelete: (id: string) => void
}

export function ChartComment({ note, chart, series, containerEl, isAddingNote, onUpdate, onDelete }: ChartCommentProps) {
  const bubbleRef = useRef<HTMLDivElement>(null)
  const svgLineRef = useRef<SVGLineElement>(null)
  const circleRef = useRef<SVGCircleElement>(null)
  const [text, setText] = useState(note.text)
  const [isEditing, setIsEditing] = useState(!note.text)
  const isDraggingRef = useRef(false)
  const dragStart = useRef({ clientX: 0, clientY: 0, offX: 0, offY: 0 })
  const currentOffset = useRef({ x: note.bubbleOffsetX || 20, y: note.bubbleOffsetY || -80 })

  const getAnchorPx = useCallback(() => {
    // Attempt perfect chart mapping first
    if (chart && series && note.anchorTime !== undefined && note.anchorPrice !== undefined) {
      const cx = chart.timeScale().timeToCoordinate(note.anchorTime as any)
      const cy = series.priceToCoordinate(note.anchorPrice)
      if (cx !== null && cy !== null) return { x: cx, y: cy }
      return null // It's off canvas because its data was stripped
    }
    // Fallback to strict ratios if missing time/price completely (legacy prep)
    const { width, height } = containerEl.getBoundingClientRect()
    return {
      x: (note.anchorRatioX || 0) * width,
      y: (note.anchorRatioY || 0) * height,
    }
  }, [containerEl, note.anchorRatioX, note.anchorRatioY, note.anchorTime, note.anchorPrice, chart, series])

  const rafRef = useRef<number>()

  const updateLayout = useCallback(() => {
    // Always reschedule even if refs aren't ready yet — loop must never die
    if (!bubbleRef.current || !svgLineRef.current || !circleRef.current) {
      rafRef.current = requestAnimationFrame(updateLayout)
      return
    }
    const anchor = getAnchorPx()
    
    if (!anchor) {
      bubbleRef.current.style.opacity = '0'
      bubbleRef.current.style.pointerEvents = 'none'
      svgLineRef.current.style.opacity = '0'
      circleRef.current.style.opacity = '0'
      rafRef.current = requestAnimationFrame(updateLayout)
      return
    }

    const bx = anchor.x + currentOffset.current.x
    const by = anchor.y + currentOffset.current.y
    
    // Bubble
    bubbleRef.current.style.transform = `translate(${bx}px, ${by}px)`
    bubbleRef.current.style.opacity = '1'
    bubbleRef.current.style.pointerEvents = 'all'
    
    // Line
    svgLineRef.current.style.opacity = '1'
    svgLineRef.current.setAttribute('x1', String(anchor.x))
    svgLineRef.current.setAttribute('y1', String(anchor.y))
    svgLineRef.current.setAttribute('x2', String(bx + 10))
    svgLineRef.current.setAttribute('y2', String(by + 10))
    
    // Dot
    circleRef.current.style.opacity = '1'
    circleRef.current.setAttribute('cx', String(anchor.x))
    circleRef.current.setAttribute('cy', String(anchor.y))

    rafRef.current = requestAnimationFrame(updateLayout)
  }, [getAnchorPx])

  useEffect(() => {
    rafRef.current = requestAnimationFrame(updateLayout)
    const ro = new ResizeObserver(updateLayout)
    ro.observe(containerEl)
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      ro.disconnect()
    }
  }, [containerEl, updateLayout])

  const handlePointerDown = (e: React.PointerEvent) => {
    if (isEditing || isAddingNote) return
    e.preventDefault()
    e.stopPropagation()
    isDraggingRef.current = true
    dragStart.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      offX: currentOffset.current.x,
      offY: currentOffset.current.y,
    }
    document.body.style.cursor = 'grabbing'
  }

  const handlePointerMove = useCallback((e: PointerEvent) => {
    if (!isDraggingRef.current) return
    currentOffset.current.x = dragStart.current.offX + (e.clientX - dragStart.current.clientX)
    currentOffset.current.y = dragStart.current.offY + (e.clientY - dragStart.current.clientY)
    updateLayout()
  }, [updateLayout])

  const handlePointerUp = useCallback(() => {
    if (!isDraggingRef.current) return
    isDraggingRef.current = false
    document.body.style.cursor = ''
    onUpdate(note.id, { bubbleOffsetX: currentOffset.current.x, bubbleOffsetY: currentOffset.current.y })
  }, [note.id, onUpdate])

  useEffect(() => {
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
    }
  }, [handlePointerMove, handlePointerUp])

  const handleSaveText = () => {
    setIsEditing(false)
    onUpdate(note.id, { text })
  }

  return (
    <>
      {/* Anchor dot + connector line */}
      <svg
        style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 10, overflow: 'visible' }}
      >
        <line
          ref={svgLineRef}
          stroke="var(--text-secondary)"
          strokeWidth="1.5"
          strokeDasharray="5,4"
          x1="0" y1="0" x2="0" y2="0"
        />
        {/* Anchor dot */}
        <circle
          ref={circleRef}
          cx="0"
          cy="0"
          r="4"
          fill="#D85A30"
          stroke="white"
          strokeWidth="1.5"
        />
      </svg>

      {/* Bubble */}
      <div
        ref={bubbleRef}
        className={styles.commentBubble}
        style={{
          position: 'absolute',
          top: 0, left: 0,
          opacity: 0,
          zIndex: 11,
          pointerEvents: isAddingNote ? 'none' : 'auto',
          cursor: isDraggingRef.current ? 'grabbing' : isEditing ? 'text' : 'grab',
        }}
        onPointerDown={handlePointerDown}
      >
        <div className={styles.commentHeader}>
          <div className={styles.commentDragHandle}>
            <span style={{ fontSize: 10, opacity: 0.5, paddingLeft: 6, lineHeight: '20px' }}>⠿ drag</span>
          </div>
          <button
            className={styles.commentDeleteBtn}
            onPointerDown={e => {
              e.stopPropagation()
              e.preventDefault()
              onDelete(note.id)
            }}
          >
            ✕
          </button>
        </div>
        <div className={styles.commentBody}>
          {isEditing ? (
            <textarea
              autoFocus
              className={styles.commentTextarea}
              value={text}
              onChange={e => setText(e.target.value)}
              onBlur={handleSaveText}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSaveText() }
              }}
              onPointerDown={e => e.stopPropagation()}
            />
          ) : (
            <div
              className={styles.commentText}
              onDoubleClick={e => { e.stopPropagation(); setIsEditing(true) }}
            >
              {text || <span style={{ opacity: 0.4 }}>Double-click to edit</span>}
            </div>
          )}
        </div>
      </div>
    </>
  )
}
