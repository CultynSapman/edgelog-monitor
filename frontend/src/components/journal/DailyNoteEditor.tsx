import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getDailyNote, upsertDailyNote, getDailyNoteOptions } from '../../services/api'
import { format } from 'date-fns'
import styles from './DailyNoteEditor.module.css'

interface Props {
  date: string
  onClose?: () => void
}

export default function DailyNoteEditor({ date, onClose }: Props) {
  const qc = useQueryClient()
  const { data: note } = useQuery({ queryKey: ['daily-note', date], queryFn: () => getDailyNote(date) })
  const { data: options } = useQuery({ queryKey: ['daily-note-options'], queryFn: getDailyNoteOptions })

  const [form, setForm] = useState({ note: '', mood: '', market_conditions: '', goals: '', lessons: '' })
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (note) setForm({
      note: note.note || '',
      mood: note.mood || '',
      market_conditions: note.market_conditions || '',
      goals: note.goals || '',
      lessons: note.lessons || '',
    })
  }, [note])

  const mutation = useMutation({
    mutationFn: () => upsertDailyNote(date, form),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['daily-notes'] })
      qc.invalidateQueries({ queryKey: ['daily-note', date] })
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    }
  })

  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))

  const moods = options?.moods ?? ['great', 'good', 'neutral', 'off', 'bad']
  const conditions = options?.market_conditions ?? []

  const moodColor: Record<string, string> = {
    great: '#0F6E56', good: '#1D9E75', neutral: '#888780',
    off: '#BA7517', bad: '#993C1D'
  }

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <div className={styles.dateLabel}>{format(new Date(date + 'T12:00:00'), 'EEEE, MMMM d yyyy')}</div>
        <div className={styles.headerRight}>
          {note?.net_pnl != null && (
            <span className={`${styles.pnlBadge} ${note.net_pnl >= 0 ? styles.green : styles.red}`}>
              {note.net_pnl >= 0 ? '+' : ''}${note.net_pnl.toFixed(2)}
            </span>
          )}
          {onClose && <button className={styles.closeBtn} onClick={onClose}>✕</button>}
        </div>
      </div>

      <div className={styles.body}>
        <div className={styles.row}>
          <div className={styles.fieldGroup}>
            <label className={styles.label}>Mood going in</label>
            <div className={styles.chipRow}>
              {moods.map((m: string) => (
                <button
                  key={m}
                  className={`${styles.chip} ${form.mood === m ? styles.chipActive : ''}`}
                  style={form.mood === m ? { background: moodColor[m], color: '#fff', borderColor: moodColor[m] } : {}}
                  onClick={() => set('mood', form.mood === m ? '' : m)}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.fieldGroup}>
            <label className={styles.label}>Market conditions</label>
            <div className={styles.chipRow}>
              {conditions.map((c: string) => (
                <button
                  key={c}
                  className={`${styles.chip} ${form.market_conditions === c ? styles.chipActive : ''}`}
                  onClick={() => set('market_conditions', form.market_conditions === c ? '' : c)}
                >
                  {c.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={styles.fieldGroup}>
          <label className={styles.label}>Pre-market goals / plan</label>
          <textarea className={styles.textarea} rows={2} placeholder="What were you planning to trade today?" value={form.goals} onChange={e => set('goals', e.target.value)} />
        </div>

        <div className={styles.fieldGroup}>
          <label className={styles.label}>Journal entry</label>
          <textarea className={styles.textarea} rows={4} placeholder="How did the day go? Any notable moments?" value={form.note} onChange={e => set('note', e.target.value)} />
        </div>

        <div className={styles.fieldGroup}>
          <label className={styles.label}>Lessons learned</label>
          <textarea className={styles.textarea} rows={2} placeholder="What would you do differently?" value={form.lessons} onChange={e => set('lessons', e.target.value)} />
        </div>

        <div className={styles.footer}>
          <button className={styles.saveBtn} onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? 'Saving...' : saved ? '✓ Saved' : 'Save note'}
          </button>
        </div>
      </div>
    </div>
  )
}
