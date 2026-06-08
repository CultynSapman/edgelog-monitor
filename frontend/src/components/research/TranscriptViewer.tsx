import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getTranscript } from '../../services/api'
import styles from './Intel.module.css'

function Speaker({ name, content }: { name: string; content: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.speaker}>
      <div className={styles.speakerName} onClick={() => setOpen(o => !o)}>
        <span>{name}</span><span>{open ? '−' : '+'}</span>
      </div>
      {open && <div className={styles.speakerBody}>{content}</div>}
    </div>
  )
}

export default function TranscriptViewer({ symbol }: { symbol: string }) {
  // Button-triggered to conserve provider quota — only fetch on demand.
  const [load, setLoad] = useState(false)
  const { data, isLoading } = useQuery({
    queryKey: ['intel-transcript', symbol],
    queryFn: () => getTranscript(symbol),
    staleTime: 24 * 60 * 60 * 1000,
    enabled: load && !!symbol,
  })

  if (!load) {
    return <button className={styles.loadBtn} onClick={() => setLoad(true)}>Load earnings transcript</button>
  }
  if (isLoading) return <div className={styles.loading}>Loading transcript…</div>

  const t = data?.data
  if (!t || !t.sections?.length) return <div className={styles.empty}>No transcript available.</div>

  return (
    <div className={styles.wrap}>
      <div className={styles.sectionTitle}>
        Transcript {t.quarter ? `Q${t.quarter}` : ''} {t.year || ''}
      </div>
      {t.sections.map((s: any, i: number) => (
        <Speaker key={i} name={s.speaker || 'Speaker'} content={s.content || ''} />
      ))}
    </div>
  )
}
