import { useQuery } from '@tanstack/react-query'
import { getInsiders } from '../../services/api'
import styles from './Intel.module.css'

function fmtShares(v: number | null | undefined): string {
  if (v == null) return '—'
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M'
  if (v >= 1e3) return (v / 1e3).toFixed(0) + 'K'
  return String(v)
}

export default function InsiderTable({ symbol }: { symbol: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['intel-insiders', symbol],
    queryFn: () => getInsiders(symbol),
    staleTime: 24 * 60 * 60 * 1000,
    enabled: !!symbol,
  })

  if (isLoading) return <div className={styles.loading}>Loading insiders…</div>
  const rows: any[] = data?.data ?? []
  if (!rows.length) return <div className={styles.empty}>No recent insider filings.</div>

  return (
    <table className={styles.table}>
      <thead>
        <tr><th>Insider</th><th>Type</th><th>Shares</th><th>Price</th></tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const buy = (r.transaction_type || '').toLowerCase().startsWith('b')
          return (
            <tr key={i}>
              <td title={`${r.name || ''} ${r.date || ''}`}>{r.name || '—'}</td>
              <td><span className={`${styles.badge} ${buy ? styles.badgeBuy : styles.badgeSell}`}>{r.transaction_type || '—'}</span></td>
              <td>{fmtShares(r.shares)}</td>
              <td>{r.price != null ? '$' + Number(r.price).toFixed(2) : '—'}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
