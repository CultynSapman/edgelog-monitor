import { useQuery } from '@tanstack/react-query'
import { getNews } from '../../services/api'
import styles from './Intel.module.css'

function sentColor(label?: string | null, score?: number | null): string {
  const l = (label || '').toLowerCase()
  if (l.includes('bull') || l.includes('positive')) return 'var(--green)'
  if (l.includes('bear') || l.includes('negative')) return 'var(--red)'
  if (score != null) {
    if (score > 0.15) return 'var(--green)'
    if (score < -0.15) return 'var(--red)'
  }
  return 'var(--text-tertiary)'
}

function when(ts?: string | null): string {
  if (!ts) return ''
  // AlphaVantage uses "YYYYMMDDThhmmss"; others use ISO
  const iso = /^\d{8}T\d{6}$/.test(ts)
    ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(9, 11)}:${ts.slice(11, 13)}`
    : ts
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export default function NewsFeed({ symbol }: { symbol: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['intel-news', symbol],
    queryFn: () => getNews(symbol),
    staleTime: 60 * 60 * 1000,
    enabled: !!symbol,
  })

  if (isLoading) return <div className={styles.loading}>Loading news…</div>
  const items: any[] = data?.data ?? []
  if (!items.length) return <div className={styles.empty}>No recent news.</div>

  return (
    <div className={styles.wrap}>
      {items.map((n, i) => (
        <a key={i} href={n.url} target="_blank" rel="noreferrer" className={styles.newsItem}>
          <div className={styles.newsTitle}>
            <span className={styles.sentDot} style={{ background: sentColor(n.sentiment_label, n.sentiment_score) }} />
            <span>{n.title}</span>
          </div>
          <div className={styles.newsMeta}>
            <span>{n.source || ''}</span>
            <span>{when(n.time_published)}</span>
          </div>
        </a>
      ))}
    </div>
  )
}
