import { useQuery } from '@tanstack/react-query'
import { LineChart, Line, YAxis, ResponsiveContainer } from 'recharts'
import { getEconomicSeries, getTopMovers, getIpoCalendar } from '../../services/api'
import styles from './MacroPanel.module.css'

const INDICATORS: { key: string; label: string }[] = [
  { key: 'fedfunds', label: 'Fed Funds Rate' },
  { key: 'cpi', label: 'CPI' },
  { key: 'gdp', label: 'Real GDP' },
  { key: 'dgs10', label: '10Y Treasury' },
  { key: 'unrate', label: 'Unemployment' },
  { key: 'payems', label: 'Nonfarm Payroll' },
]

function IndicatorCard({ ind }: { ind: { key: string; label: string } }) {
  const { data, isLoading } = useQuery({
    queryKey: ['macro-econ', ind.key],
    queryFn: () => getEconomicSeries(ind.key),
    staleTime: 24 * 60 * 60 * 1000,
  })

  const series = data?.data
  const points: { date: string; value: number }[] = series?.data ?? []
  const latest = points.length ? points[points.length - 1] : null

  return (
    <div className={styles.card}>
      <div className={styles.cardLabel}>{ind.label}</div>
      <div className={styles.cardValue}>
        {isLoading ? '…' : latest ? `${latest.value.toLocaleString()}${series?.unit === '%' ? '%' : ''}` : '—'}
      </div>
      <div className={styles.cardMeta}>
        {latest ? `as of ${latest.date}${series?.unit && series.unit !== '%' ? ` · ${series.unit}` : ''}` : 'no data'}
      </div>
      <div className={styles.spark}>
        {points.length > 1 && (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points}>
              <YAxis hide domain={['dataMin', 'dataMax']} />
              <Line type="monotone" dataKey="value" stroke="var(--green)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  )
}

function MoverColumn({ title, rows }: { title: string; rows: any[] }) {
  return (
    <div className={styles.moverCol}>
      <div className={styles.moverHead}>{title}</div>
      {rows.length === 0 ? (
        <div className={styles.empty}>—</div>
      ) : (
        <table className={styles.table}>
          <tbody>
            {rows.slice(0, 10).map((r, i) => {
              const pct = parseFloat(String(r.change_pct ?? '').replace('%', ''))
              return (
                <tr key={i}>
                  <td className={styles.sym}>{r.symbol}</td>
                  <td>{r.price != null ? `$${Number(r.price).toFixed(2)}` : '—'}</td>
                  <td className={pct >= 0 ? styles.green : styles.red}>
                    {isNaN(pct) ? (r.change_pct ?? '—') : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}

export default function MacroPanel() {
  const movers = useQuery({ queryKey: ['macro-movers'], queryFn: getTopMovers, staleTime: 5 * 60 * 1000 })
  const ipos = useQuery({ queryKey: ['macro-ipos'], queryFn: getIpoCalendar, staleTime: 24 * 60 * 60 * 1000 })

  const m = movers.data?.data ?? { gainers: [], losers: [], most_active: [] }
  const ipoRows: any[] = ipos.data?.data ?? []

  return (
    <div className={styles.wrap}>
      <section>
        <div className={styles.sectionTitle}>Economic Indicators</div>
        <div className={styles.grid}>
          {INDICATORS.map(ind => <IndicatorCard key={ind.key} ind={ind} />)}
        </div>
      </section>

      <section>
        <div className={styles.sectionTitle}>Top Movers</div>
        <div className={styles.movers}>
          <MoverColumn title="Gainers" rows={m.gainers ?? []} />
          <MoverColumn title="Losers" rows={m.losers ?? []} />
          <MoverColumn title="Most Active" rows={m.most_active ?? []} />
        </div>
      </section>

      <section>
        <div className={styles.sectionTitle}>IPO Calendar</div>
        <div className={styles.moverCol}>
          {ipoRows.length === 0 ? (
            <div className={styles.empty}>No upcoming IPOs.</div>
          ) : (
            <table className={styles.table}>
              <tbody>
                {ipoRows.slice(0, 25).map((r, i) => (
                  <tr key={i}>
                    <td className={styles.sym}>{r.symbol || '—'}</td>
                    <td>{r.name || ''}</td>
                    <td>{r.ipo_date || ''}</td>
                    <td>{r.exchange || ''}</td>
                    <td>{r.price_range || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  )
}
