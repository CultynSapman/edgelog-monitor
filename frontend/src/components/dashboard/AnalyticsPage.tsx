import { useQuery } from '@tanstack/react-query'
import { getPnlBySetup, getPnlByEmotion, getPnlByDay } from '../../services/api'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import styles from './AnalyticsPage.module.css'

function BreakdownChart({ data, labelKey, title }: {
  data: { [key: string]: unknown; pnl: number }[]
  labelKey: string
  title: string
}) {
  if (!data.length) return (
    <div className={styles.empty}>No data yet for {title.toLowerCase()}</div>
  )
  return (
    <div className={`card ${styles.chartCard}`}>
      <div className={styles.chartTitle}>{title}</div>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 80 }}>
          <XAxis
            type="number"
            tickFormatter={v => `$${(v as number).toLocaleString()}`}
            tick={{ fontSize: 11, fill: 'var(--text-tertiary)' }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            type="category"
            dataKey={labelKey}
            tick={{ fontSize: 12, fill: 'var(--text-secondary)' }}
            axisLine={false}
            tickLine={false}
            width={76}
          />
          <Tooltip
            formatter={(v: number) => [`$${v.toLocaleString('en-US', { minimumFractionDigits: 2 })}`, 'Net P&L']}
            contentStyle={{ background: 'var(--bg-primary)', border: '0.5px solid var(--border)', borderRadius: 8, fontSize: 12 }}
          />
          <Bar dataKey="pnl" radius={[0, 3, 3, 0]} barSize={20}>
            {data.map((_d, i) => (
              <Cell key={i} fill={(_d.pnl as number) >= 0 ? '#1D9E75' : '#D85A30'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

export default function AnalyticsPage() {
  const { data: setupData }   = useQuery({ queryKey: ['by-setup'],   queryFn: getPnlBySetup })
  const { data: emotionData } = useQuery({ queryKey: ['by-emotion'], queryFn: getPnlByEmotion })
  const { data: dayData }     = useQuery({ queryKey: ['by-day'],     queryFn: getPnlByDay })

  return (
    <div className={styles.page}>
      <div className={styles.label}>Performance breakdowns</div>
      <div className={styles.grid}>
        <BreakdownChart
          data={setupData?.by_setup ?? []}
          labelKey="setup"
          title="P&L by setup type"
        />
        <BreakdownChart
          data={emotionData?.by_emotion ?? []}
          labelKey="emotion"
          title="P&L by emotion tag"
        />
        <BreakdownChart
          data={dayData?.by_day ?? []}
          labelKey="day"
          title="P&L by day of week"
        />
      </div>
      <div className={styles.hint}>
        Tag your trades with setup types and emotion tags in the Journal view to unlock these breakdowns.
        Emotion tagging is one of the most powerful tools for identifying when your discipline breaks down.
      </div>
    </div>
  )
}
