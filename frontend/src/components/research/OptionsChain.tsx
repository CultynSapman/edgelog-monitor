import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getIntelOptions } from '../../services/api'
import styles from './Intel.module.css'

// Narrow 220px rail → single-column with a Calls/Puts toggle (not side-by-side).
export default function OptionsChain({ symbol }: { symbol: string }) {
  const [side, setSide] = useState<'calls' | 'puts'>('calls')
  const { data, isLoading } = useQuery({
    queryKey: ['intel-options', symbol],
    queryFn: () => getIntelOptions(symbol),
    staleTime: 15 * 60 * 1000,
    enabled: !!symbol,
  })

  if (isLoading) return <div className={styles.loading}>Loading options…</div>
  const chain = data?.data
  if (!chain || (!chain.calls?.length && !chain.puts?.length)) {
    return <div className={styles.empty}>No options data.</div>
  }

  const rows: any[] = (side === 'calls' ? chain.calls : chain.puts) ?? []

  return (
    <div className={styles.wrap}>
      <div className={styles.pcr}>
        Put/Call: <b>{chain.put_call_ratio ?? '—'}</b>
        {chain.expiry_date ? `  ·  Exp ${chain.expiry_date}` : ''}
      </div>
      <div className={styles.toggleRow}>
        <button className={`${styles.toggleBtn} ${side === 'calls' ? styles.toggleActive : ''}`} onClick={() => setSide('calls')}>
          Calls
        </button>
        <button className={`${styles.toggleBtn} ${side === 'puts' ? styles.toggleActive : ''}`} onClick={() => setSide('puts')}>
          Puts
        </button>
      </div>
      <table className={styles.table}>
        <thead>
          <tr><th>Strike</th><th>Last</th><th>Vol</th><th>OI</th><th>IV</th></tr>
        </thead>
        <tbody>
          {rows.slice(0, 60).map((o, i) => (
            <tr key={i}>
              <td>{o.strike ?? '—'}</td>
              <td>{o.last ?? '—'}</td>
              <td>{o.volume ?? '—'}</td>
              <td>{o.open_interest ?? '—'}</td>
              <td>{o.iv != null ? Number(o.iv).toFixed(2) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
