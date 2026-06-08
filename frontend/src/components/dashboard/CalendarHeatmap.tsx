import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listDailyNotes } from '../../services/api'
import { format, startOfMonth, endOfMonth, eachDayOfInterval, getDay, addMonths, subMonths } from 'date-fns'
import styles from './CalendarHeatmap.module.css'

interface DayData {
  date: string
  net_pnl: number | null
  trade_count: number
  mood?: string
  note?: string
}

function getColor(pnl: number | null, max: number): string {
  if (pnl == null) return 'transparent'
  if (pnl === 0) return 'var(--color-background-secondary, #f0efe9)'
  if (pnl > 0) {
    const intensity = Math.min(pnl / max, 1)
    if (intensity > 0.66) return '#0F6E56'
    if (intensity > 0.33) return '#1D9E75'
    return '#9FE1CB'
  } else {
    const intensity = Math.min(Math.abs(pnl) / max, 1)
    if (intensity > 0.66) return '#993C1D'
    if (intensity > 0.33) return '#D85A30'
    return '#F5C4B3'
  }
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

export default function CalendarHeatmap({ onDayClick }: { onDayClick?: (date: string) => void }) {
  const [current, setCurrent] = useState(new Date())
  const year = current.getFullYear()
  const month = current.getMonth() + 1

  const { data: days = [] } = useQuery({
    queryKey: ['daily-notes', year, month],
    queryFn: () => listDailyNotes(year, month),
  })

  const byDate: Record<string, DayData> = {}
  for (const d of days) byDate[d.date] = d

  const monthStart = startOfMonth(current)
  const monthEnd = endOfMonth(current)
  const allDays = eachDayOfInterval({ start: monthStart, end: monthEnd })
  const startPad = getDay(monthStart)

  const pnls = days.map((d: DayData) => Math.abs(d.net_pnl ?? 0)).filter(Boolean)
  const maxPnl = pnls.length ? Math.max(...pnls) : 1

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <button className={styles.navBtn} onClick={() => setCurrent(subMonths(current, 1))}>←</button>
        <span className={styles.monthLabel}>{MONTHS[month - 1]} {year}</span>
        <button className={styles.navBtn} onClick={() => setCurrent(addMonths(current, 1))}>→</button>
      </div>

      <div className={styles.dayLabels}>
        {DAYS.map(d => <div key={d} className={styles.dayLabel}>{d}</div>)}
      </div>

      <div className={styles.grid}>
        {Array.from({ length: startPad }).map((_, i) => (
          <div key={`pad-${i}`} className={styles.emptyCell} />
        ))}
        {allDays.map(day => {
          const dateStr = format(day, 'yyyy-MM-dd')
          const data = byDate[dateStr]
          const pnl = data?.net_pnl ?? null
          const color = getColor(pnl, maxPnl)
          const isWeekend = [0, 6].includes(getDay(day))

          return (
            <div
              key={dateStr}
              className={`${styles.cell} ${isWeekend ? styles.weekend : ''} ${data?.note ? styles.hasNote : ''}`}
              style={{ background: color !== 'transparent' ? color : undefined }}
              title={pnl != null ? `${format(day, 'MMM d')}: ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} (${data?.trade_count ?? 0} trades)` : format(day, 'MMM d')}
              onClick={() => onDayClick?.(dateStr)}
            >
              <span className={styles.dayNum} style={{ color: pnl != null ? (Math.abs(pnl / maxPnl) > 0.4 ? '#fff' : undefined) : undefined }}>
                {format(day, 'd')}
              </span>
              {pnl != null && (
                <span className={styles.pnlLabel} style={{ color: Math.abs(pnl / maxPnl) > 0.4 ? 'rgba(255,255,255,0.85)' : undefined }}>
                  {pnl >= 0 ? '+' : ''}{pnl >= 1000 ? `$${(pnl/1000).toFixed(1)}k` : `$${Math.round(pnl)}`}
                </span>
              )}
              {data?.note && <div className={styles.noteDot} />}
            </div>
          )
        })}
      </div>

      <div className={styles.legend}>
        <span className={styles.legendLabel}>Loss</span>
        {['#993C1D','#D85A30','#F5C4B3','var(--color-background-secondary)','#9FE1CB','#1D9E75','#0F6E56'].map((c, i) => (
          <div key={i} className={styles.legendSwatch} style={{ background: c }} />
        ))}
        <span className={styles.legendLabel}>Gain</span>
      </div>
    </div>
  )
}
