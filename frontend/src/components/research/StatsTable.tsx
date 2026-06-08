import { useQuery } from '@tanstack/react-query'
import { getResearchFinancials } from '../../services/api'
import styles from './StatsTable.module.css'

interface Quarter {
  label: string
  period: string
  eps: number | null
  revenue: number | null
  eps_yoy: number | null
  rev_yoy: number | null
}

interface Props {
  symbol: string
}

function fmtEps(v: number | null): string {
  if (v == null) return '—'
  return (v >= 0 ? '' : '') + '$' + Math.abs(v).toFixed(2) + (v < 0 ? ' L' : '')
}

function fmtRev(v: number | null): string {
  if (v == null) return '—'
  if (Math.abs(v) >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B'
  if (Math.abs(v) >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M'
  return '$' + v.toLocaleString()
}

function YoySpan({ v }: { v: number | null }) {
  if (v == null) return <span className={styles.yoy}>—</span>
  const cls = v >= 0 ? styles.green : styles.red
  return <span className={`${styles.yoy} ${cls}`}>{v >= 0 ? '+' : ''}{v.toFixed(1)}%</span>
}

export default function StatsTable({ symbol }: Props) {
  const { data, isLoading } = useQuery({
    queryKey: ['research-financials', symbol],
    queryFn: () => getResearchFinancials(symbol),
    staleTime: 24 * 60 * 60 * 1000,
    enabled: !!symbol,
  })

  if (isLoading) return <div className={styles.wrapper}><span className={styles.placeholder}>Loading financials…</span></div>

  const quarters: Quarter[] = data?.quarters ?? []
  if (quarters.length === 0) return <div className={styles.wrapper}><span className={styles.placeholder}>No quarterly data available</span></div>

  return (
    <div className={styles.wrapper}>
      <div className={styles.title}>Stats Table</div>
      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.rowLabel} />
              {quarters.map(q => (
                <th key={q.period} className={styles.qHeader}>{q.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className={styles.rowLabel}>Earnings</td>
              {quarters.map(q => (
                <td key={q.period} className={styles.cell}>
                  <span className={`${styles.mainVal} ${q.eps != null && q.eps < 0 ? styles.red : ''}`}>
                    {fmtEps(q.eps)}
                  </span>
                  <YoySpan v={q.eps_yoy} />
                </td>
              ))}
            </tr>
            <tr>
              <td className={styles.rowLabel}>Sales</td>
              {quarters.map(q => (
                <td key={q.period} className={styles.cell}>
                  <span className={styles.mainVal}>{fmtRev(q.revenue)}</span>
                  <YoySpan v={q.rev_yoy} />
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}
