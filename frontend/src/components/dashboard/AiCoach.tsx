import { useState } from 'react'
import { askCoach } from '../../services/api'
import styles from './AiCoach.module.css'

interface Insight { type: 'success' | 'warning' | 'info'; title: string; body: string }

export default function AiCoach({ insights }: { insights: Insight[] }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [loading, setLoading] = useState(false)

  const handleAsk = async () => {
    if (!question.trim()) return
    setLoading(true)
    setAnswer('')
    try {
      const res = await askCoach(question)
      setAnswer(res.answer)
    } catch {
      setAnswer('Could not reach AI coach. Check your ANTHROPIC_API_KEY in .env')
    } finally {
      setLoading(false)
    }
  }

  const borderColor: Record<string, string> = {
    success: 'var(--green)',
    warning: 'var(--amber)',
    info: '#378ADD',
  }

  return (
    <div className={`card ${styles.aiCard}`}>
      <div className={styles.header}>
        <div className={styles.icon}>✦</div>
        <span className={styles.title}>AI coach</span>
      </div>

      {insights.length === 0 && (
        <div className={styles.emptyInsights}>Import 5+ trades to unlock AI insights</div>
      )}

      {insights.map((ins, i) => (
        <div key={i} className={styles.insight} style={{ borderLeftColor: borderColor[ins.type] }}>
          <strong>{ins.title}</strong>
          <span>{ins.body}</span>
        </div>
      ))}

      {answer && (
        <div className={styles.answer}>
          <strong>Coach</strong>
          <span>{answer}</span>
        </div>
      )}

      <div className={styles.inputRow}>
        <input
          className={styles.input}
          placeholder="Ask about your trades..."
          value={question}
          onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleAsk()}
          disabled={loading}
        />
        <button className={styles.sendBtn} onClick={handleAsk} disabled={loading}>
          {loading ? '...' : 'Ask'}
        </button>
      </div>
    </div>
  )
}
