import React, { useState } from 'react'
import { AnnotationItem } from './ChartComment'

// ── Ledger computation ────────────────────────────────────────────────────────

export interface LedgerRow {
  id: string
  time: any
  side: 'buy' | 'sell'
  qty: number
  price: number
  costBasis: number
  position: number
  tradePnl: number | null
  runningPnl: number
}

export function computeLedger(annotations: AnnotationItem[]): LedgerRow[] {
  const trades = annotations
    .filter(a => a.type === 'trade' && a.side && a.quantity && a.anchorPrice !== undefined && a.anchorTime !== undefined)
    .sort((a, b) => {
      const ta = a.anchorTime; const tb = b.anchorTime
      if (ta < tb) return -1; if (ta > tb) return 1; return 0
    })

  const rows: LedgerRow[] = []
  let position = 0, costBasis = 0, runningPnl = 0

  for (const t of trades) {
    const side = t.side!, qty = t.quantity!, price = t.anchorPrice!, dir = side === 'buy' ? 1 : -1
    let tradePnl: number | null = null

    if (position === 0) {
      position = qty * dir; costBasis = price
    } else if (Math.sign(position) === dir) {
      const prevQty = Math.abs(position), newQty = prevQty + qty
      costBasis = (prevQty * costBasis + qty * price) / newQty
      position = newQty * dir
    } else {
      const closingQty = Math.min(qty, Math.abs(position))
      tradePnl = position > 0 ? closingQty * (price - costBasis) : closingQty * (costBasis - price)
      runningPnl += tradePnl
      const newPos = position + qty * dir
      if (newPos === 0) { costBasis = 0; position = 0 }
      else if (Math.sign(newPos) !== Math.sign(position)) { costBasis = price; position = newPos }
      else { position = newPos }
    }

    rows.push({ id: t.id, time: t.anchorTime, side, qty, price,
      costBasis: position !== 0 ? costBasis : 0, position, tradePnl, runningPnl })
  }
  return rows
}

// ── Time helpers ──────────────────────────────────────────────────────────────
// anchorTime is "fake-UTC": toTime() converts ET wall-clock → UTC-encoded seconds.
// new Date(anchorTime * 1000) in UTC therefore gives the correct ET date & time.

function utcPartsFromAnchor(anchorTime: number) {
  const d = new Date(anchorTime * 1000)
  return {
    year:  d.getUTCFullYear(),
    month: String(d.getUTCMonth() + 1).padStart(2, '0'),
    day:   String(d.getUTCDate()).padStart(2, '0'),
    hour:  String(d.getUTCHours()).padStart(2, '0'),
    min:   String(d.getUTCMinutes()).padStart(2, '0'),
  }
}

function formatTime(anchorTime: any, multiday: boolean): string {
  if (anchorTime === undefined || anchorTime === null) return '—'
  try {
    const src = typeof anchorTime === 'number' ? anchorTime
      : (() => {
          const norm = (anchorTime as string).includes('T') ? anchorTime : (anchorTime as string).replace(' ', 'T')
          const s = (norm as string).endsWith('Z') ? norm : norm + 'Z'
          return new Date(s as string).getTime() / 1000
        })()
    if (isNaN(src as number)) return String(anchorTime)
    const { month, day, hour, min } = utcPartsFromAnchor(src as number)
    return multiday ? `${month}/${day} ${hour}:${min}` : `${hour}:${min}`
  } catch { return String(anchorTime) }
}

// datetime-local value ("YYYY-MM-DDTHH:MM") from anchorTime
function anchorToInput(anchorTime: any, multiday: boolean): string {
  if (typeof anchorTime !== 'number') return multiday ? '' : '09:30'
  const { year, month, day, hour, min } = utcPartsFromAnchor(anchorTime)
  return multiday ? `${year}-${month}-${day}T${hour}:${min}` : `${hour}:${min}`
}

// Build anchorTime from user input
function buildAnchorTime(input: string, multiday: boolean, referenceAnchor: any, tradingDate?: string): number {
  if (multiday) {
    // input = "YYYY-MM-DDTHH:MM" — treat as fake-UTC (ET wall-clock)
    return new Date(`${input}:00Z`).getTime() / 1000
  }
  // input = "HH:MM" — combine with trading date from reference annotation
  let dateStr: string
  if (typeof referenceAnchor === 'number') {
    const { year, month, day } = utcPartsFromAnchor(referenceAnchor)
    dateStr = `${year}-${month}-${day}`
  } else {
    // Prefer the study's ET trading date — falling back to today's UTC date causes
    // off-by-one-day bugs when this is called after 8 PM ET (UTC has already rolled over).
    dateStr = tradingDate ?? new Date().toISOString().substring(0, 10)
  }
  return new Date(`${dateStr}T${input}:00Z`).getTime() / 1000
}

function fmt$(n: number) { return `${n >= 0 ? '+' : ''}$${n.toFixed(2)}` }

// ── Component ─────────────────────────────────────────────────────────────────

interface TradeLedgerProps {
  annotations: AnnotationItem[]
  tradeMode?: 'intraday' | 'multiday'
  tradingDate?: string  // study's ET trading date as "YYYY-MM-DD"; prevents UTC rollover bug
  onUpdate?: (id: string, updates: Partial<AnnotationItem>) => void
  onDelete?: (id: string) => void
  onAdd?: (trade: Omit<AnnotationItem, 'id'>) => void
}

export function TradeLedger({ annotations, tradeMode = 'intraday', tradingDate, onUpdate, onDelete, onAdd }: TradeLedgerProps) {
  const rows = computeLedger(annotations)
  const multiday = tradeMode === 'multiday'

  // ── Inline edit state ──────────────────────────────────────────────────────
  const [editingCell, setEditingCell] = useState<{ id: string; field: 'qty' | 'price' } | null>(null)
  const [editValue, setEditValue] = useState('')

  const startEdit = (id: string, field: 'qty' | 'price', current: number) => {
    if (!onUpdate) return
    setEditingCell({ id, field }); setEditValue(String(current))
  }
  const commitEdit = () => {
    if (!editingCell || !onUpdate) return
    const { id, field } = editingCell
    if (field === 'qty') { const v = parseInt(editValue); if (v > 0) onUpdate(id, { quantity: v }) }
    else { const v = parseFloat(editValue); if (!isNaN(v) && v > 0) onUpdate(id, { anchorPrice: v }) }
    setEditingCell(null)
  }
  const handleEditKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); commitEdit() }
    if (e.key === 'Escape') setEditingCell(null)
  }
  const toggleSide = (row: LedgerRow) => onUpdate && onUpdate(row.id, { side: row.side === 'buy' ? 'sell' : 'buy' })

  // ── Add row state ──────────────────────────────────────────────────────────
  const [adding, setAdding] = useState(false)
  const [addSide, setAddSide] = useState<'buy' | 'sell'>('buy')
  const [addQty, setAddQty] = useState('100')
  const [addPrice, setAddPrice] = useState('')
  const [addTime, setAddTime] = useState('09:30')

  const openAddRow = () => {
    const lastAnchor = rows.length > 0 ? rows[rows.length - 1].time : null
    const refSecs = typeof lastAnchor === 'number' ? lastAnchor + 60 : null  // +1 min default
    setAddTime(refSecs ? anchorToInput(refSecs, multiday) : multiday ? '' : '09:30')
    setAddSide('buy'); setAddQty('100'); setAddPrice('')
    setAdding(true)
  }

  const commitAdd = () => {
    if (!onAdd) return
    const qty = parseInt(addQty), price = parseFloat(addPrice)
    if (!(qty > 0) || !(price > 0) || !addTime) return
    const refAnchor = rows.length > 0 ? rows[0].time : null
    onAdd({ type: 'trade', side: addSide, quantity: qty, anchorPrice: price,
      anchorTime: buildAnchorTime(addTime, multiday, refAnchor, tradingDate) })
    setAdding(false)
  }
  const handleAddKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); commitAdd() }
    if (e.key === 'Escape') setAdding(false)
  }

  const canEdit = !!onUpdate
  const showExtraCol = canEdit || !!onDelete
  const colSpan = 8 + (showExtraCol ? 1 : 0)
  const lastRow = rows.length > 0 ? rows[rows.length - 1] : null

  return (
    <div style={{ overflowX: 'auto', border: '0.5px solid var(--border)', borderRadius: 6, marginBottom: 12 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontFamily: 'var(--font-mono)', tableLayout: 'auto' }}>
        <thead>
          <tr style={{ background: 'var(--bg-secondary)', borderBottom: '0.5px solid var(--border)' }}>
            <th style={TH}>Time</th>
            <th style={TH}>Side</th>
            <th style={{ ...TH, textAlign: 'right' }}>Qty</th>
            <th style={{ ...TH, textAlign: 'right' }}>Price</th>
            <th style={{ ...TH, textAlign: 'right' }}>Cost Basis</th>
            <th style={{ ...TH, textAlign: 'right' }}>Position</th>
            <th style={{ ...TH, textAlign: 'right' }}>Trade P&L</th>
            <th style={{ ...TH, textAlign: 'right' }}>Running P&L</th>
            {showExtraCol && <th style={TH} />}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && !adding && (
            <tr><td colSpan={colSpan} style={{ ...TD, color: 'var(--text-tertiary)', fontStyle: 'italic', textAlign: 'center', padding: 10 }}>No trade annotations yet.</td></tr>
          )}

          {rows.map((row, i) => {
            const editQty   = editingCell?.id === row.id && editingCell.field === 'qty'
            const editPrice = editingCell?.id === row.id && editingCell.field === 'price'
            return (
              <tr key={row.id} style={{ borderBottom: (i < rows.length - 1 || adding) ? '0.5px solid var(--border-subtle, var(--border))' : undefined }}>

                <td style={TD}>{formatTime(row.time, multiday)}</td>

                <td style={TD}>
                  <span onClick={() => toggleSide(row)}
                    style={{ color: row.side === 'buy' ? '#1D9E75' : '#D85A30', fontWeight: 600, cursor: canEdit ? 'pointer' : 'default', userSelect: 'none', padding: '1px 4px', borderRadius: 3 }}
                    title={canEdit ? 'Click to toggle' : undefined}>
                    {row.side === 'buy' ? '▲ Buy' : '▼ Sell'}
                  </span>
                </td>

                <td style={{ ...TD, textAlign: 'right', cursor: canEdit ? 'text' : 'default' }} onClick={() => !editQty && startEdit(row.id, 'qty', row.qty)}>
                  {editQty
                    ? <input autoFocus type="number" min={1} step={1} value={editValue} onChange={e => setEditValue(e.target.value)} onBlur={commitEdit} onKeyDown={handleEditKey} style={inputStyle} />
                    : <span style={canEdit ? editableSpan : undefined}>{row.qty}</span>}
                </td>

                <td style={{ ...TD, textAlign: 'right', cursor: canEdit ? 'text' : 'default' }} onClick={() => !editPrice && startEdit(row.id, 'price', row.price)}>
                  {editPrice
                    ? <input autoFocus type="number" min={0.01} step={0.01} value={editValue} onChange={e => setEditValue(e.target.value)} onBlur={commitEdit} onKeyDown={handleEditKey} style={inputStyle} />
                    : <span style={canEdit ? editableSpan : undefined}>${row.price.toFixed(2)}</span>}
                </td>

                <td style={{ ...TD, textAlign: 'right', color: 'var(--text-secondary)' }}>
                  {row.position !== 0 ? `$${row.costBasis.toFixed(2)}` : <span style={{ opacity: 0.4 }}>—</span>}
                </td>
                <td style={{ ...TD, textAlign: 'right', fontWeight: 500, color: row.position > 0 ? '#1D9E75' : row.position < 0 ? '#D85A30' : 'var(--text-tertiary)' }}>
                  {row.position > 0 ? `+${row.position}` : row.position < 0 ? `${row.position}` : 'Flat'}
                </td>
                <td style={{ ...TD, textAlign: 'right', color: row.tradePnl === null ? 'var(--text-tertiary)' : row.tradePnl >= 0 ? '#1D9E75' : '#D85A30' }}>
                  {row.tradePnl === null ? <span style={{ opacity: 0.4 }}>—</span> : fmt$(row.tradePnl)}
                </td>
                <td style={{ ...TD, textAlign: 'right', fontWeight: 600, color: row.runningPnl > 0 ? '#1D9E75' : row.runningPnl < 0 ? '#D85A30' : 'var(--text-secondary)' }}>
                  {fmt$(row.runningPnl)}
                </td>

                {showExtraCol && (
                  <td style={{ ...TD, textAlign: 'center', width: 24 }}>
                    {onDelete && <button onClick={() => onDelete(row.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)', fontSize: 11, padding: '0 2px' }} title="Remove">✕</button>}
                  </td>
                )}
              </tr>
            )
          })}

          {/* ── Add row ─────────────────────────────────────────────────────── */}
          {adding && (
            <tr style={{ background: 'rgba(29,158,117,0.04)' }}>
              <td style={TD}>
                <input
                  type={multiday ? 'datetime-local' : 'time'}
                  value={addTime}
                  onChange={e => setAddTime(e.target.value)}
                  onKeyDown={handleAddKey}
                  style={{ ...inputStyle, width: multiday ? 148 : 80 }}
                />
              </td>
              <td style={TD}>
                <button type="button" onClick={() => setAddSide(s => s === 'buy' ? 'sell' : 'buy')}
                  style={{ background: 'none', border: `1px solid ${addSide === 'buy' ? '#1D9E75' : '#D85A30'}`, borderRadius: 3, padding: '1px 6px', cursor: 'pointer', color: addSide === 'buy' ? '#1D9E75' : '#D85A30', fontWeight: 600, fontSize: 12, fontFamily: 'var(--font-mono)' }}>
                  {addSide === 'buy' ? '▲ Buy' : '▼ Sell'}
                </button>
              </td>
              <td style={{ ...TD, textAlign: 'right' }}>
                <input autoFocus type="number" min={1} step={1} placeholder="Qty" value={addQty}
                  onChange={e => setAddQty(e.target.value)} onKeyDown={handleAddKey} style={inputStyle} />
              </td>
              <td style={{ ...TD, textAlign: 'right' }}>
                <input type="number" min={0.01} step={0.01} placeholder="Price" value={addPrice}
                  onChange={e => setAddPrice(e.target.value)} onKeyDown={handleAddKey} style={inputStyle} />
              </td>
              <td /><td /><td /><td />
              {showExtraCol && (
                <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                  <button onClick={commitAdd} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#1D9E75', fontWeight: 700, fontSize: 13, padding: '0 4px' }} title="Confirm">✓</button>
                  <button onClick={() => setAdding(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)', fontSize: 11, padding: '0 2px' }} title="Cancel">✕</button>
                </td>
              )}
            </tr>
          )}
        </tbody>

        <tfoot>
          <tr style={{ borderTop: '1px solid var(--border)', background: 'var(--bg-secondary)' }}>
            <td style={{ ...TD, fontSize: 11 }} colSpan={5}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {lastRow ? (
                  <span style={{ color: lastRow.position !== 0 ? (lastRow.position > 0 ? '#1D9E75' : '#D85A30') : 'var(--text-tertiary)' }}>
                    {lastRow.position !== 0
                      ? `Open: ${lastRow.position > 0 ? 'Long' : 'Short'} ${Math.abs(lastRow.position)} @ $${lastRow.costBasis.toFixed(2)}`
                      : 'Flat'}
                  </span>
                ) : (
                  <span style={{ color: 'var(--text-tertiary)' }}>No trades</span>
                )}
                {onAdd && !adding && (
                  <button onClick={openAddRow}
                    style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 3, padding: '1px 8px', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                    + Add
                  </button>
                )}
              </div>
            </td>
            <td style={{ ...TD, textAlign: 'right', color: 'var(--text-secondary)', fontSize: 11, fontWeight: 500 }} colSpan={2}>Net P&L</td>
            <td style={{ ...TD, textAlign: 'right', fontWeight: 700, fontSize: 13, color: !lastRow ? 'var(--text-tertiary)' : lastRow.runningPnl > 0 ? '#1D9E75' : lastRow.runningPnl < 0 ? '#D85A30' : 'var(--text-secondary)' }}>
              {lastRow ? fmt$(lastRow.runningPnl) : '$0.00'}
            </td>
            {showExtraCol && <td />}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

// ── Styles ────────────────────────────────────────────────────────────────────

const TH: React.CSSProperties = {
  padding: '5px 10px', textAlign: 'left', fontWeight: 500, fontSize: 11,
  color: 'var(--text-secondary)', whiteSpace: 'nowrap', userSelect: 'none',
}
const TD: React.CSSProperties = { padding: '5px 10px', whiteSpace: 'nowrap' }
const inputStyle: React.CSSProperties = {
  width: 72, padding: '1px 4px', fontSize: 12, fontFamily: 'var(--font-mono)',
  textAlign: 'right', background: 'var(--bg-primary)', color: 'var(--text-primary)',
  border: '1px solid var(--border)', borderRadius: 3, outline: 'none',
}
const editableSpan: React.CSSProperties = {
  borderBottom: '1px dashed var(--border)', cursor: 'text', paddingBottom: 1,
}
