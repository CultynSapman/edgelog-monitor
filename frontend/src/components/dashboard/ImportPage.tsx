import { useState, useRef } from 'react'
import { importCSV } from '../../services/api'
import styles from './ImportPage.module.css'

export default function ImportPage() {
  const [dragging, setDragging] = useState(false)
  const [result, setResult] = useState<{ imported: number; skipped: number } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const handleFile = async (file: File) => {
    setLoading(true)
    setResult(null)
    setError('')
    try {
      const res = await importCSV(file, 'generic')
      setResult(res)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Import failed')
    } finally {
      setLoading(false)
    }
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) handleFile(file)
  }

  return (
    <div className={styles.page}>
      <div className={styles.section}>
        <div className={styles.sectionTitle}>CSV import</div>

        <div
          className={`${styles.dropzone} ${dragging ? styles.dragging : ''}`}
          onDragOver={e => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => fileRef.current?.click()}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".csv"
            style={{ display: 'none' }}
            onChange={e => { if (e.target.files?.[0]) handleFile(e.target.files[0]) }}
          />
          {loading
            ? <span className={styles.dropText}>Importing...</span>
            : <>
                <span className={styles.dropIcon}>↑</span>
                <span className={styles.dropText}>Drop CSV here or click to browse</span>
                <span className={styles.dropSub}>.csv files only</span>
              </>
          }
        </div>

        {result && (
          <div className={styles.successBar}>
            ✓ Imported {result.imported} trades
            {result.skipped > 0 && ` (${result.skipped} skipped — check format)`}
          </div>
        )}
        {error && <div className={styles.errorBar}>{error}</div>}

        <div className={styles.formatBox}>
          <div className={styles.formatTitle}>Generic CSV format</div>
          <code className={styles.formatCode}>
            symbol,asset_type,side,quantity,entry_price,entry_time,exit_price,exit_time,commissions,notes<br />
            NVDA,stock,long,100,878.40,2024-04-01T09:35:00,894.10,2024-04-01T10:12:00,2.50,"Breakout from consolidation"<br />
            ES,future,short,2,5241,2024-04-01T10:00:00,5228,2024-04-01T10:45:00,4.00,"FOMC fade"<br />
            SPY 540P,option,long,10,2.34,2024-04-02T09:40:00,1.10,2024-04-02T15:00:00,10.00,"Held too long"
          </code>
        </div>
      </div>
    </div>
  )
}
