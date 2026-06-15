import { useState } from 'react'
import { useQuery, useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { getAlerts, updateAlert, deleteAlert, createAlert, type PriceAlert, type AlertCreatePayload, type AlertCondition } from '../../services/api'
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

// OR alerts: stages sharing a 'group' value form one ANDed branch; branches are ORed.
function orBranches(stages: PriceAlert['stages']): number[][] {
  const branches = new Map<string, number[]>()
  ;(stages ?? []).forEach((s, i) => {
    const key = s.group != null ? `g${s.group}` : `_solo${i}`
    branches.set(key, [...(branches.get(key) ?? []), i])
  })
  return [...branches.values()]
}

function StageChips({ a }: { a: PriceAlert }) {
  const stages = a.stages ?? []

  // OR: branches joined with "or"; conditions within a branch joined with "&".
  if (a.combine === 'or') {
    return (
      <span className={styles.chips}>
        {orBranches(stages).map((branch, bi) => (
          <span key={bi}>
            {bi > 0 && <span className={styles.sep}> or </span>}
            {branch.map((si, j) => (
              <span key={si}>
                {j > 0 && <span className={styles.sep}> &amp; </span>}
                <span className={styles.chip}>
                  {stages[si].label}
                  {stages[si].last_level != null && <span className={styles.lvl}> ({stages[si].last_level!.toFixed(2)})</span>}
                </span>
              </span>
            ))}
          </span>
        ))}
      </span>
    )
  }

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
            {a.combine === 'sequence' ? `Step ${a.current_stage + 1}/${(a.stages ?? []).length}`
              : a.combine === 'or' ? 'OR' : 'AND'}
          </span>
        ) : a.target_type === 'gap' ? (
          <span className={styles.combineBadge}>◧ enters</span>
        ) : a.target_type === 'gapmove' ? (
          <span className={styles.combineBadge}>{a.gap_kind === 'up' ? '⭜ opens' : '⭝ opens'}</span>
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
        ) : a.target_type === 'gapmove' ? (
          <span className={styles.indSpec}>
            {a.label}
            {a.last_level != null && <span className={styles.lvl}> · prev close {a.last_level.toFixed(2)}</span>}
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

  const [mode, setMode] = useState<'price' | 'indicator' | 'gap' | 'gapmove'>('price')
  const [sym, setSym] = useState('')
  const [op, setOp] = useState<'above' | 'below'>('above')
  const [thr, setThr] = useState('')
  const [indicator, setIndicator] = useState<'ema' | 'sma' | 'vwap'>('ema')
  const [period, setPeriod] = useState('20')
  const [timeframe, setTimeframe] = useState<'daily' | 'intraday'>('daily')
  const [indOp, setIndOp] = useState<'touch' | 'above' | 'below'>('touch')
  const [gapKind, setGapKind] = useState<'support' | 'resistance'>('support')
  const [gapDir, setGapDir] = useState<'up' | 'down'>('down')
  const [gapPct, setGapPct] = useState('')

  // Staged conditions for a multi-step alert (each carries a display label).
  const [steps, setSteps] = useState<(AlertCondition & { label: string })[]>([])
  const [combine, setCombine] = useState<'sequence' | 'and' | 'or'>('sequence')

  // Build a condition (+ label) from the current form, or null if invalid.
  function buildCondition(): (AlertCondition & { label: string }) | null {
    if (mode === 'price') {
      const t = parseFloat(thr)
      if (isNaN(t) || t <= 0) return null
      return { target: 'price', operator: op, threshold: t, label: `${op} $${t}` }
    }
    if (mode === 'gap') {
      return { target: 'gap', gap_kind: gapKind, label: `${gapKind} gap` }
    }
    if (mode === 'gapmove') {
      const pct = parseFloat(gapPct)
      const hasPct = !isNaN(pct) && pct > 0
      return {
        target: 'gapmove', direction: gapDir, ...(hasPct ? { gap_pct: pct } : {}),
        label: `gap ${gapDir}${hasPct ? ` ≥${pct}%` : ''}`,
      }
    }
    if (indicator === 'vwap') {
      return { target: 'indicator', indicator: 'vwap', operator: indOp, label: `${indOp} VWAP` }
    }
    const p = parseInt(period, 10)
    if (isNaN(p) || p <= 0) return null
    return { target: 'indicator', indicator, period: p, timeframe, operator: indOp, label: `${indOp} ${p} ${indicator.toUpperCase()}` }
  }

  function addManual() {
    if (!sym.trim()) return
    const c = buildCondition()
    if (!c) return
    const { label: _l, ...cond } = c
    create.mutate({ symbol: sym.trim().toUpperCase(), ...cond })
    setSym(''); setThr('')
  }

  function addStep() {
    const c = buildCondition()
    if (!c) return
    setSteps(s => [...s, c])
    setThr('')   // keep symbol + the rest so the next step is quick to set
  }

  function createCompound() {
    if (!sym.trim() || steps.length < 2) return
    // OR: stamp each step's branch (default = its own); other combines have no branches.
    const stages: AlertCondition[] = steps.map(({ label: _l, group, ...c }, i) =>
      combine === 'or' ? { ...c, group: group ?? i + 1 } : c)
    create.mutate({ symbol: sym.trim().toUpperCase(), type: combine, stages })
    setSym(''); setThr(''); setSteps([])
  }

  // "(gap down & below VWAP) or resistance gap" — live shape of the OR being built.
  function orPreviewText(): string {
    const branches = new Map<number, string[]>()
    steps.forEach((s, i) => {
      const g = s.group ?? i + 1
      branches.set(g, [...(branches.get(g) ?? []), s.label])
    })
    return [...branches.values()]
      .map(ls => (ls.length > 1 ? `(${ls.join(' & ')})` : ls[0]))
      .join(' or ')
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
          <button className={mode === 'gapmove' ? styles.modeActive : styles.modeBtn} onClick={() => setMode('gapmove')} title="Today's open gapping vs the prior close">Gap move</button>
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
        ) : mode === 'gapmove' ? (
          <>
            <select className={styles.sel} value={gapDir} onChange={e => setGapDir(e.target.value as 'up' | 'down')}>
              <option value="down">gaps down</option>
              <option value="up">gaps up</option>
            </select>
            <input
              className={styles.numInput}
              type="number"
              step="0.1"
              placeholder="min % (any)"
              title="Minimum open gap % — empty = any gap"
              value={gapPct}
              onChange={e => setGapPct(e.target.value)}
              style={{ width: 100 }}
            />
          </>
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
        <button className={styles.stepBtn} onClick={addStep} title="Stage this condition as a step in a multi-step alert">+ Step</button>
        <span className={styles.hint}>Or 🔔 Generate from notes on any watchlist.</span>
      </div>

      {steps.length > 0 && (
        <div className={styles.builder}>
          <div className={styles.combineToggle}>
            <button className={combine === 'sequence' ? styles.combineActive : styles.combineBtn} onClick={() => setCombine('sequence')}>Sequence (in order)</button>
            <button className={combine === 'and' ? styles.combineActive : styles.combineBtn} onClick={() => setCombine('and')}>AND (all at once)</button>
            <button className={combine === 'or' ? styles.combineActive : styles.combineBtn} onClick={() => setCombine('or')} title="Fires when ANY branch hits — give steps the same branch number to require them together">OR (any)</button>
          </div>
          <div className={styles.stepList}>
            {steps.map((s, i) => (
              <span key={i} className={styles.stepChip}>
                {combine === 'sequence' && <span className={styles.stepIdx}>{i + 1}</span>}
                {combine === 'or' && (
                  <select
                    className={styles.branchSel}
                    title="Branch — steps sharing a branch number must all be true together; branches are ORed"
                    value={s.group ?? i + 1}
                    onChange={e => {
                      const g = parseInt(e.target.value, 10)
                      setSteps(arr => arr.map((q, j) => j === i ? { ...q, group: g } : q))
                    }}
                  >
                    {steps.map((_, bi) => <option key={bi} value={bi + 1}>br {bi + 1}</option>)}
                  </select>
                )}
                <span>{s.label}</span>
                <button className={styles.stepX} onClick={() => setSteps(arr => arr.filter((_, j) => j !== i))} title="Remove step">✕</button>
                {combine === 'sequence' && i < steps.length - 1 && <span className={styles.stepSep}>→</span>}
              </span>
            ))}
          </div>
          {combine === 'or' && steps.length >= 2 && (
            <div className={styles.orPreview}>fires on: {orPreviewText()}</div>
          )}
          <div className={styles.builderActions}>
            <button className={styles.addBtn} disabled={!sym.trim() || steps.length < 2} onClick={createCompound}>
              Create {combine === 'sequence' ? 'sequence' : combine === 'and' ? 'AND' : 'OR'} ({steps.length} steps)
            </button>
            <button className={styles.stepBtn} onClick={() => setSteps([])}>Clear</button>
            {steps.length < 2 && <span className={styles.hint}>Add at least 2 steps. Configure a condition above and press “+ Step”.</span>}
          </div>
        </div>
      )}

      {alerts.length === 0 && <div className={styles.empty}>No alerts yet.</div>}
      <AlertTable title="Active" rows={active} upd={upd} del={del} />
      <AlertTable title="Triggered" rows={triggered} upd={upd} del={del} />
    </div>
  )
}
