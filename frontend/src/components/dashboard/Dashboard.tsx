import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getSummary, getPnlOverTime, getPnlByHour, getInsights, getTrades } from '../../services/api'
import PnlChart from './PnlChart'
import HourChart from './HourChart'
import TradeTable from '../journal/TradeTable'
import AiCoach from './AiCoach'
import CalendarHeatmap from './CalendarHeatmap'
import DailyNoteEditor from '../journal/DailyNoteEditor'
import styles from './Dashboard.module.css'

function fmt(n: number | undefined, prefix = '$') {
  if (n == null) return '—'
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${n < 0 ? '-' : ''}${prefix}${abs}`
}

function MetricCard({ label, value, sub, green }: { label: string; value: string; sub?: string; green?: boolean }) {
  return (
    <div className={styles.metricCard}>
      <div className={styles.metricLabel}>{label}</div>
      <div className={`${styles.metricValue} ${green != null ? (green ? 'green' : 'red') : ''}`}>{value}</div>
      {sub && <div className={styles.metricSub}>{sub}</div>}
    </div>
  )
}

export default function Dashboard() {
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const { data: summary } = useQuery({ queryKey: ['summary'], queryFn: () => getSummary() })
  const { data: pnlTime } = useQuery({ queryKey: ['pnl-time'], queryFn: () => getPnlOverTime() })
  const { data: byHour } = useQuery({ queryKey: ['by-hour'], queryFn: () => getPnlByHour() })
  const { data: insights } = useQuery({ queryKey: ['insights'], queryFn: () => getInsights() })
  const { data: tradesData } = useQuery({ queryKey: ['trades'], queryFn: () => getTrades({ page_size: 20 }) })

  const pnl = summary?.net_pnl ?? 0
  const winRate = summary?.win_rate ?? 0

  return (
    <div className={styles.dashboard}>
      <div className={styles.sectionLabel}>Performance summary</div>
      <div className={styles.metricsRow}>
        <MetricCard
          label="Net P&L (MTD)"
          value={fmt(pnl)}
          sub={`${pnl >= 0 ? '+' : ''}${((pnl / 50000) * 100).toFixed(1)}% on capital`}
          green={pnl >= 0}
        />
        <MetricCard
          label="Win rate"
          value={`${winRate.toFixed(1)}%`}
          sub={`${summary?.total_winners ?? 0} wins / ${summary?.total_trades ?? 0} trades`}
        />
        <MetricCard
          label="Avg R:R"
          value={summary?.avg_loss ? Math.abs((summary.avg_win ?? 0) / summary.avg_loss).toFixed(2) : '—'}
          sub={`Avg win ${fmt(summary?.avg_win)} / loss ${fmt(summary?.avg_loss)}`}
        />
        <MetricCard
          label="Profit factor"
          value={summary?.profit_factor?.toFixed(2) ?? '—'}
          sub={`${summary?.total_trades ?? 0} total trades`}
          green={(summary?.profit_factor ?? 0) >= 1}
        />
      </div>

      <div className={styles.twoCol}>
        <div className={`card ${styles.chartCard}`}>
          <div className={styles.chartHeader}>
            <span className={styles.chartTitle}>Cumulative P&L</span>
          </div>
          <PnlChart data={pnlTime?.series ?? []} />
        </div>
        <AiCoach insights={insights?.insights ?? []} />
      </div>

      <div className={`card ${styles.chartCard}`}>
        <div className={styles.chartHeader}>
          <span className={styles.chartTitle}>P&L by time of day</span>
        </div>
        <HourChart data={byHour?.by_hour ?? []} />
      </div>

      <div className={styles.sectionLabel}>Recent trades</div>
      <TradeTable trades={tradesData?.trades ?? []} />

      <div className={styles.calendarRow}>
        <div className={`card ${styles.chartCard}`}>
          <div className={styles.chartHeader}>
            <span className={styles.chartTitle}>Daily P&L calendar</span>
            <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Click a day to add notes</span>
          </div>
          <CalendarHeatmap onDayClick={setSelectedDay} />
        </div>
        {selectedDay && (
          <DailyNoteEditor date={selectedDay} onClose={() => setSelectedDay(null)} />
        )}
      </div>
    </div>
  )
}
