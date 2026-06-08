import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from 'recharts'

interface HourData { hour: number; pnl: number; count: number }

const hourLabel = (h: number) => {
  if (h === 0) return '12am'
  if (h < 12) return `${h}am`
  if (h === 12) return '12pm'
  return `${h - 12}pm`
}

export default function HourChart({ data }: { data: HourData[] }) {
  if (!data.length) {
    return (
      <div style={{ height: 140, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-tertiary)', fontSize: 13 }}>
        Import trades to see your best trading hours
      </div>
    )
  }

  return (
    <ResponsiveContainer width="100%" height={140}>
      <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="30%">
        <XAxis
          dataKey="hour"
          tickFormatter={hourLabel}
          tick={{ fontSize: 11, fill: 'var(--text-tertiary)' }}
          axisLine={false}
          tickLine={false}
        />
        <YAxis
          tickFormatter={v => `$${v}`}
          tick={{ fontSize: 11, fill: 'var(--text-tertiary)' }}
          axisLine={false}
          tickLine={false}
          width={60}
        />
        <Tooltip
          formatter={(v: number, _: string, props: { payload?: HourData }) => [
            `$${v.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
            `${props.payload?.count ?? 0} trades`
          ]}
          labelFormatter={l => hourLabel(Number(l))}
          contentStyle={{ background: 'var(--bg-primary)', border: '0.5px solid var(--border)', borderRadius: 8, fontSize: 12 }}
        />
        <Bar dataKey="pnl" radius={[3, 3, 0, 0]}>
          {data.map((d, i) => (
            <Cell key={i} fill={d.pnl >= 0 ? '#1D9E75' : '#D85A30'} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
