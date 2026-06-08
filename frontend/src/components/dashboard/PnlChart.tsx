import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'
import { format, parseISO } from 'date-fns'

interface Point { date: string; cumulative: number; pnl: number }

export default function PnlChart({ data }: { data: Point[] }) {
  if (!data.length) {
    return (
      <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-tertiary)', fontSize: 13 }}>
        No trade data yet — import trades to see your P&L curve
      </div>
    )
  }

  const isPositive = (data.length > 0 ? data[data.length - 1].cumulative : 0) >= 0
  const color = isPositive ? '#1D9E75' : '#D85A30'

  return (
    <ResponsiveContainer width="100%" height={200}>
      <AreaChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="pnlGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={color} stopOpacity={0.15} />
            <stop offset="95%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <XAxis
          dataKey="date"
          tickFormatter={d => { try { return format(parseISO(d), 'MMM d') } catch { return d } }}
          tick={{ fontSize: 11, fill: 'var(--text-tertiary)' }}
          axisLine={false}
          tickLine={false}
          interval="preserveStartEnd"
        />
        <YAxis
          tickFormatter={v => `$${(v as number).toLocaleString()}`}
          tick={{ fontSize: 11, fill: 'var(--text-tertiary)' }}
          axisLine={false}
          tickLine={false}
          width={70}
        />
        <Tooltip
          formatter={(v: number) => [`$${v.toLocaleString('en-US', { minimumFractionDigits: 2 })}`, 'Cumulative P&L']}
          labelFormatter={l => { try { return format(parseISO(l as string), 'MMM d, yyyy') } catch { return l } }}
          contentStyle={{ background: 'var(--bg-primary)', border: '0.5px solid var(--border)', borderRadius: 8, fontSize: 12 }}
        />
        <ReferenceLine y={0} stroke="var(--border-md)" strokeDasharray="3 3" />
        <Area
          type="monotone"
          dataKey="cumulative"
          stroke={color}
          strokeWidth={2}
          fill="url(#pnlGrad)"
          dot={false}
          activeDot={{ r: 4, strokeWidth: 0 }}
        />
      </AreaChart>
    </ResponsiveContainer>
  )
}
