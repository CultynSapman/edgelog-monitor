import { useState } from 'react'
import { useQuery, useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { getAlerts, updateAlert, deleteAlert, createAlert, type PriceAlert, type AlertCreatePayload } from '../../services/api'
import styles from './AlertsPage.module.css'

type UpdMut = UseMutationResult<unknown, unknown, { id: string; data: Record<string, unknown> }, unknown>
type DelMut = UseMutationResult<unknown, unknown, string, unknown>

function opLabel(op: string): string {
  return op === 'above' ? '▲ above' : op === 'below' ? '▼ below' : '◎ touch'
}
function nextOp(a: PriceAlert): string {
  if (a.target_type === 'indicator') {
    return a.operator === 'above' ? 'below' : a.operator === 'below' ? 'touch' : 'above'
  }
  return a.operator === 'above' ? 'below' : 'above'
}

function StageChips({ a }: { a: PriceAlert }) {
  const stages = a.stages ?? []

  // AND: all conditions live at once — show them joined, no progress.
  if (a.combine === 'and') {
    return (
      <span className={styles.chips}>
        {stages.map((s, i) => (
          <span key={i}>
            {i > 0 && <span className={styles.sep}> &amp; </span>}
            <span className={styles.chip}>
              {s.label}{s.last_level != null && <span className={styles.lvl}> ({s.last_level.toFixed(2)})</span>}
            </span>
          </span>
        ))}
      </span>
    )
  }

  // Sequence: numbered steps with done ✓ / watching / pending status.
  return (
    <span className={styles.steps}>
      {stages.map((s, i) => {
        const status = i < a.current_stage ? 'done' : i === a.current_stage ? 'now' : 'pending'
        const cls = status === 'done' ? styles.stepDone : status === 'now' ? styles.stepNow : styles.stepPending
        return (
          <span key={i} className={styles.step}>
            {i > 0 && <span className={styles.arrow}>→</span>}
            <span className={`${styles.stepPill} ${cls}`}>
              <span className={styles.stepNum}>{status === 'done' ? '✓' : i + 1}</span>
              <span>{s.label}{s.last_level != null && <span className={styles.lvl}> · {s.last_level.toFixed(2)}</span>}</span>
              {status === 'now' && a.active && <span className={styles.watching}>watching</span>}
            </span>
          </span>
        )
      })}
    </span>
  )
}

function AlertRow({ a, upd, del }: { a: PriceAlert; upd: UpdMut; del: DelMut }) {
  const [thr, setThr] = useState(a.threshold != null ? String(a.threshold) : '')
  const isCompound = !!a.combine

  function commit() {
    const t = parseFloat(thr)
    if (!isNaN(t) && t > 0 && t !== a.threshold) upd.mutate({ id: a.id, data: { threshold: t } })
    else setThr(a.threshold != null ? String(a.threshold) : '')
  }

  return (
    <tr className={a.active ? '' : styles.dim}>
      <td className={styles.sym}>{a.symbol}</td>
      <td>
        {isCompound ? (
          <span className={styles.combineBadge}>
            {a.combine === 'sequence' ? `Step ${a.current_stage + 1}/${(a.stages ?? []).length}` : 'AND'}
          </span>
        ) : a.target_type === 'gap' ? (
          <span className={styles.combineBadge}>◧ enters</span>
        ) : (
          <button className={styles.opBtn} title="Cycle direction" onClick={() => upd.mutate({ id: a.id, data: { operator: nextOp(a) } })}>
            {opLabel(a.operator)}
          </button>
        )}
      </td>
      <td>
        {isCompound ? (
          <StageChips a={a} />
        ) : a.target_type === 'indicator' ? (
          <span className={styles.indSpec}>
            {a.label}
            {a.last_level != null && <span className={styles.lvl}> · now {a.last_level.toFixed(2)}</span>}
          </span>
        ) : a.target_type === 'gap' ? (
          <span className={styles.indSpec}>
            {a.label}
            {a.gap_bottom != null && a.gap_top != null &&
              <span className={styles.lvl}> · {a.gap_bottom.toFixed(2)}–{a.gap_top.toFixed(2)}</span>}
          </span>
        ) : (
          <input
            className={styles.thrInput}
            type="number"
            value={thr}
            onChange={e => setThr(e.target.value)}
            onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
          />
        )}
      </td>
      <td className={styles.reason} title={a.reason ?? ''}>{a.reason || '—'}</td>
      <td>
        {a.active
          ? <span className={styles.activeBadge}>active</span>
          : <span className={styles.trigBadge}>✓ triggered{a.trigger_price != null ? ` @ ${a.trigger_price}` : ''}</span>}
      </td>
      <td>
        <input
          type="checkbox"
          checked={a.active}
          title={a.active ? 'Disable' : 'Re-arm'}
          onChange={e => upd.mutate({ id: a.id, data: { active: e.target.checked } })}
        />
      </td>
      <td><button className={styles.delBtn} title="Delete" onClick={() => del.mutate(a.id)}>×</button></td>
    </tr>
  )
}

function AlertTable({ title, rows, upd, del }: { title: string; rows: PriceAlert[]; upd: UpdMut; del: DelMut }) {
  if (rows.length === 0) return null
  return (
    <div className={styles.section}>
      <div className={styles.sectionTitle}>{title} ({rows.length})</div>
      <table className={styles.table}>
        <thead>
          <tr><th>Symbol</th><th>Direction</th><th>Level</th><th>Reason</th><th>Status</th><th>On</th><th /></tr>
        </thead>
        <tbody>{rows.map(a => <AlertRow key={a.id} a={a} upd={upd} del={del} />)}</tbody>
      </table>
    </div>
  )
}

export default function AlertsPage() {
  const qc = useQueryClient()
  const { data: alerts = [] } = useQuery({ queryKey: ['alerts'], queryFn: getAlerts, refetchInterval: 30_000 })
  const invalidate = () => qc.invalidateQueries({ queryKey: ['alerts'] })

  const upd = useMutation({ mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) => updateAlert(id, data), onSuccess: invalidate }) as UpdMut
  const del = useMutation({ mutationFn: (id: string) => deleteAlert(id), onSuccess: invalidate }) as DelMut
  const create = useMutation({ mutationFn: (d: AlertCreatePayload) => createAlert(d), onSuccess: invalidate })

  const [mode, setMode] = useState<'price' | 'indicator' | 'gap'>('price')
  const [sym, setSym] = useState('')
  const [op, setOp] = useState<'above' | 'below'>('above')
  const [thr, setThr] = useState('')
  const [indicator, setIndicator] = useState<'ema' | 'sma' | 'vwap'>('ema')
  const [period, setPeriod] = useState('20')
  const [timeframe, setTimeframe] = useState<'daily' | 'intraday'>('daily')
  const [indOp, setIndOp] = useState<'touch' | 'above' | 'below'>('touch')
  const [gapKind, setGapKind] = useState<'support' | 'resistance'>('support')

  function addManual() {
    if (!sym.trim()) return
    if (mode === 'price') {
      const t = parseFloat(thr)
      if (isNaN(t) || t <= 0) return
      create.mutate({ symbol: sym.trim().toUpperCase(), target: 'price', operator: op, threshold: t })
    } else if (mode === 'gap') {
      create.mutate({ symbol: sym.trim().toUpperCase(), target: 'gap', gap_kind: gapKind })
    } else {
      const payload: AlertCreatePayload = { symbol: sym.trim().toUpperCase(), target: 'indicator', indicator, operator: indOp, timeframe }
      if (indicator !== 'vwap') {
        const p = parseInt(period, 10)
        if (isNaN(p) || p <= 0) return
        payload.period = p
      }
      create.mutate(payload)
    }
    setSym(''); setThr('')
  }

  const active = alerts.filter(a => a.active)
  const triggered = alerts.filter(a => !a.active)

  return (
    <div className={styles.page}>
      <h1 className={styles.h1}>Price Alerts</h1>

      <div className={styles.addRow}>
        <div className={styles.modeToggle}>
          <button className={mode === 'price' ? styles.modeActive : styles.modeBtn} onClick={() => setMode('price')}>Price</button>
          <button className={mode === 'indicator' ? styles.modeActive : styles.modeBtn} onClick={() => setMode('indicator')}>Indicator</button>
          <button className={mode === 'gap' ? styles.modeActive : styles.modeBtn} onClick={() => setMode('gap')}>Gap</button>
        </div>
        <input className={styles.symInput} placeholder="Symbol" value={sym} onChange={e => setSym(e.target.value.toUpperCase())} />

        {mode === 'price' ? (
          <>
            <select className={styles.sel} value={op} onChange={e => setOp(e.target.value as 'above' | 'below')}>
              <option value="above">above</option>
              <option value="below">below</option>
            </select>
            <input className={styles.numInput} type="number" placeholder="Price" value={thr} onChange={e => setThr(e.target.value)} />
          </>
        ) : mode === 'gap' ? (
          <select className={styles.sel} value={gapKind} onChange={e => setGapKind(e.target.value as 'support' | 'resistance')}>
            <option value="support">support gap</option>
            <option value="resistance">resistance gap</option>
          </select>
        ) : (
          <>
            <select className={styles.sel} value={indicator} onChange={e => setIndicator(e.target.value as 'ema' | 'sma' | 'vwap')}>
              <option value="ema">EMA</option>
              <option value="sma">SMA</option>
              <option value="vwap">VWAP</option>
            </select>
            {indicator !== 'vwap' && (
              <input className={styles.numInput} type="number" placeholder="Period" value={period} onChange={e => setPeriod(e.target.value)} style={{ width: 80 }} />
            )}
            {indicator !== 'vwap' && (
              <select className={styles.sel} value={timeframe} onChange={e => setTimeframe(e.target.value as 'daily' | 'intraday')}>
                <option value="daily">daily</option>
                <option value="intraday">intraday</option>
              </select>
            )}
            <select className={styles.sel} value={indOp} onChange={e => setIndOp(e.target.value as 'touch' | 'above' | 'below')}>
              <option value="touch">touch</option>
              <option value="above">above</option>
              <option value="below">below</option>
            </select>
          </>
        )}
        <button className={styles.addBtn} onClick={addManual}>Add alert</button>
        <span className={styles.hint}>Or 🔔 Generate from notes on any watchlist.</span>
      </div>

      {alerts.length === 0 && <div className={styles.empty}>No alerts yet.</div>}
      <AlertTable title="Active" rows={active} upd={upd} del={del} />
      <AlertTable title="Triggered" rows={triggered} upd={upd} del={del} />
    </div>
  )
}
