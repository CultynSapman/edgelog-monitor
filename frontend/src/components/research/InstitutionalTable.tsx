import { useQuery } from '@tanstack/react-query'
import { getInstitutional } from '../../services/api'
import styles from './Intel.module.css'

function fmtShares(v: number | null | undefined): string {
  if (v == null) return '—'
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M'
  if (v >= 1e3) return (v / 1e3).toFixed(0) + 'K'
  return String(v)
}

export default function InstitutionalTable({ symbol }: { symbol: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['intel-institutional', symbol],
    queryFn: () => getInstitutional(symbol),
    staleTime: 48 * 60 * 60 * 1000,
    enabled: !!symbol,
  })

  if (isLoading) return <div className={styles.loading}>Loading holders…</div>
  const rows: any[] = data?.data ?? []
  if (!rows.length) return <div className={styles.empty}>No institutional data.</div>

  return (
    <table className={styles.table}>
      <thead>
        <tr><th>Institution</th><th>Shares</th><th>Δ</th></tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td title={r.name || ''}>{r.name || '—'}</td>
            <td>{fmtShares(r.shares)}</td>
            <td className={r.change_pct > 0 ? styles.green : r.change_pct < 0 ? styles.red : undefined}>
              {r.change_pct != null ? (r.change_pct > 0 ? '+' : '') + r.change_pct + '%' : '—'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
