import { useState, useEffect } from 'react'
import { updateTrade } from '../../services/api'
import styles from './RiskEditor.module.css'

interface Props {
  tradeId: string
  entryPrice: number
  side: 'long' | 'short'
  stopLoss?: number | null
  targetPrice?: number | null
  plannedRR?: number | null
  onUpdate?: () => void
}

export default function RiskEditor({ tradeId, entryPrice, side, stopLoss, targetPrice, plannedRR, onUpdate }: Props) {
  const [sl, setSl] = useState(stopLoss?.toString() ?? '')
  const [tp, setTp] = useState(targetPrice?.toString() ?? '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setSl(stopLoss?.toString() ?? '')
    setTp(targetPrice?.toString() ?? '')
  }, [stopLoss, targetPrice])

  const slNum = parseFloat(sl)
  const tpNum = parseFloat(tp)

  const computedRR = (() => {
    if (!slNum || !tpNum || !entryPrice) return null
    const risk = Math.abs(entryPrice - slNum)
    const reward = Math.abs(tpNum - entryPrice)
    return risk > 0 ? (reward / risk).toFixed(2) : null
  })()

  const slValid = slNum > 0 && (side === 'long' ? slNum < entryPrice : slNum > entryPrice)
  const tpValid = tpNum > 0 && (side === 'long' ? tpNum > entryPrice : tpNum < entryPrice)

  const handleSave = async () => {
    setSaving(true)
    try {
      await updateTrade(tradeId, {
        stop_loss: slNum || null,
        target_price: tpNum || null,
      })
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
      onUpdate?.()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.fields}>
        <div className={styles.field}>
          <label className={styles.label}>Stop loss</label>
          <div className={styles.inputWrap}>
            <span className={styles.prefix}>$</span>
            <input
              type="number"
              className={`${styles.input} ${sl && !slValid ? styles.invalid : ''}`}
              value={sl}
              onChange={e => setSl(e.target.value)}
              placeholder={side === 'long' ? `< ${entryPrice}` : `> ${entryPrice}`}
              step="0.01"
            />
          </div>
          {sl && !slValid && (
            <span className={styles.hint}>
              Must be {side === 'long' ? 'below' : 'above'} entry (${entryPrice})
            </span>
          )}
        </div>

        <div className={styles.field}>
          <label className={styles.label}>Target</label>
          <div className={styles.inputWrap}>
            <span className={styles.prefix}>$</span>
            <input
              type="number"
              className={`${styles.input} ${tp && !tpValid ? styles.invalid : ''}`}
              value={tp}
              onChange={e => setTp(e.target.value)}
              placeholder={side === 'long' ? `> ${entryPrice}` : `< ${entryPrice}`}
              step="0.01"
            />
          </div>
        </div>

        <div className={styles.rrBox}>
          <div className={styles.rrLabel}>Planned R:R</div>
          <div className={styles.rrValue}>
            {computedRR ? `${computedRR}R` : plannedRR ? `${plannedRR}R` : '—'}
          </div>
        </div>
      </div>

      {(sl || tp) && (
        <button
          className={styles.saveBtn}
          onClick={handleSave}
          disabled={saving || (!!sl && !slValid) || (!!tp && !tpValid)}
        >
          {saving ? 'Saving...' : saved ? '✓ Saved' : 'Save risk levels'}
        </button>
      )}
    </div>
  )
}
