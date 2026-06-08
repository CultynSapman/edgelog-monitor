import { useAppStore } from '../../store/appStore'
import styles from './TradeTable.module.css'
import { format, parseISO } from 'date-fns'

interface Trade {
  id: string
  symbol: string
  asset_type: string
  side: string
  quantity: number
  entry_price: number
  exit_price: number | null
  entry_time: string
  net_pnl: number | null
  notes: string | null
  setup_type: string | null
  emotion_tag: string | null
  candle_data_cached: boolean
}

function fmt(n: number | null) {
  if (n == null) return '—'
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${n < 0 ? '-' : '+'}$${s}`
}

function fmtDate(s: string) {
  try { return format(parseISO(s), 'MMM d') } catch { return s }
}

function fmtPrice(n: number | null) {
  if (n == null) return '—'
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export default function TradeTable({ trades }: { trades: Trade[] }) {
  const { setActivePage, setSelectedTradeId } = useAppStore()

  const handleReplay = (trade: Trade) => {
    setSelectedTradeId(trade.id)
    setActivePage('replay')
  }

  if (!trades.length) {
    return (
      <div className={`card ${styles.empty}`}>
        No trades yet — use the Import page to load your trade history
      </div>
    )
  }

  return (
    <div className={`card ${styles.tableWrap}`}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Date</th>
            <th>Symbol</th>
            <th>Type</th>
            <th>Side</th>
            <th>Qty</th>
            <th>Entry</th>
            <th>Exit</th>
            <th>P&amp;L</th>
            <th>Setup</th>
            <th>Note</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {trades.map(t => (
            <tr key={t.id}>
              <td className="mono">{fmtDate(t.entry_time)}</td>
              <td className={styles.symbol}>{t.symbol}</td>
              <td><span className="badge badge-gray">{t.asset_type}</span></td>
              <td>
                <span className={`badge ${t.side === 'long' ? 'badge-green' : 'badge-red'}`}>
                  {t.side}
                </span>
              </td>
              <td className="mono">{t.quantity}</td>
              <td className="mono">{fmtPrice(t.entry_price)}</td>
              <td className="mono">{fmtPrice(t.exit_price)}</td>
              <td className={`mono ${t.net_pnl != null ? (t.net_pnl >= 0 ? 'green' : 'red') : ''}`}>
                {fmt(t.net_pnl)}
              </td>
              <td>
                {t.setup_type
                  ? <span className="badge badge-gray">{t.setup_type}</span>
                  : <span className="muted">—</span>}
              </td>
              <td className={styles.note}>{t.notes || <span className="muted">—</span>}</td>
              <td>
                <button className={styles.replayBtn} onClick={() => handleReplay(t)}>
                  {t.candle_data_cached ? '▶ Replay' : '▶ Replay'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
