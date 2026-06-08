import styles from './IndicatorMenu.module.css'

export type IndicatorType = 'SMA' | 'EMA' | 'VWAP' | 'BB' | 'RSI' | 'MACD' | 'Volume'

export interface IndicatorConfig {
  id: string
  type: IndicatorType
  period?: number
  mult?: number    // BB std-dev multiplier
  fast?: number    // MACD
  slow?: number    // MACD
  signal?: number  // MACD
  color: string
  active: boolean
  // RSI zone coloring
  obLevel?: number   // overbought threshold (default 70)
  osLevel?: number   // oversold threshold (default 30)
  obColor?: string   // overbought line color
  osColor?: string   // oversold line color
}

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
  { id: 'vol',   type: 'Volume', color: '#1D9E75', active: true },
  { id: 'vwap',  type: 'VWAP',   color: '#9333ea', active: true },
  { id: 'bb',    type: 'BB',     period: 20, mult: 2,   color: '#6366f1', active: false },
  { id: 'sma20', type: 'SMA',    period: 20, color: '#f59e0b', active: true },
  { id: 'sma50', type: 'SMA',    period: 50, color: '#3b82f6', active: true },
  { id: 'sma200',type: 'SMA',    period: 200, color: '#f87171', active: false },
  { id: 'ema9',  type: 'EMA',    period: 9,   color: '#22d3ee', active: false },
  { id: 'ema21', type: 'EMA',    period: 21,  color: '#e879f9', active: false },
  { id: 'rsi',   type: 'RSI',    period: 14,  color: '#a855f7', active: false, obLevel: 70, osLevel: 30, obColor: '#ef4444', osColor: '#22c55e' },
  { id: 'macd',  type: 'MACD',   fast: 12, slow: 26, signal: 9, color: '#34d399', active: false },
]

// Which indicator types are "fixed" (non-deletable, appear once)
const FIXED_TYPES: IndicatorType[] = ['Volume', 'VWAP', 'BB', 'RSI', 'MACD']

interface Props {
  indicators: IndicatorConfig[]
  setIndicators: (fn: (prev: IndicatorConfig[]) => IndicatorConfig[]) => void
}

function NumInput({
  value, min = 1, max = 999, step = 1,
  onChange,
}: {
  value: number; min?: number; max?: number; step?: number
  onChange: (v: number) => void
}) {
  return (
    <input
      type="number"
      className={styles.numInput}
      value={value}
      min={min}
      max={max}
      step={step}
      onClick={e => e.stopPropagation()}
      onFocus={e => e.stopPropagation()}
      onChange={e => {
        const v = step < 1 ? parseFloat(e.target.value) : parseInt(e.target.value, 10)
        if (!isNaN(v) && v >= min && v <= max) onChange(v)
      }}
    />
  )
}

function ColorDot({ color, id, onChange }: { color: string; id: string; onChange: (c: string) => void }) {
  return (
    <label className={styles.colorDot} style={{ background: color }} title="Change color">
      <input
        type="color"
        value={color}
        className={styles.colorHidden}
        onChange={e => onChange(e.target.value)}
        onClick={e => e.stopPropagation()}
      />
    </label>
  )
}

export default function IndicatorMenu({ indicators, setIndicators }: Props) {
  function toggle(id: string) {
    setIndicators(prev => prev.map(i => i.id === id ? { ...i, active: !i.active } : i))
  }

  function update(id: string, patch: Partial<IndicatorConfig>) {
    setIndicators(prev => prev.map(i => i.id === id ? { ...i, ...patch } : i))
  }

  function remove(id: string) {
    setIndicators(prev => prev.filter(i => i.id !== id))
  }

  function addMA(type: 'SMA' | 'EMA') {
    const defaults: Record<string, number> = { SMA: 10, EMA: 10 }
    const colors: Record<string, string[]> = {
      SMA: ['#f59e0b', '#3b82f6', '#f87171', '#34d399', '#fb923c'],
      EMA: ['#22d3ee', '#e879f9', '#a855f7', '#fbbf24', '#6ee7b7'],
    }
    const existing = indicators.filter(i => i.type === type)
    const color = colors[type][existing.length % colors[type].length]
    const newInd: IndicatorConfig = {
      id: crypto.randomUUID(),
      type,
      period: defaults[type],
      color,
      active: true,
    }
    setIndicators(prev => [...prev, newInd])
  }

  const overlays   = indicators.filter(i => i.type === 'Volume' || i.type === 'VWAP' || i.type === 'BB')
  const mas        = indicators.filter(i => i.type === 'SMA' || i.type === 'EMA')
  const oscillators = indicators.filter(i => i.type === 'RSI' || i.type === 'MACD')

  function Row({ ind, showDelete = false }: { ind: IndicatorConfig; showDelete?: boolean }) {
    return (
      <>
        <div className={`${styles.row} ${ind.active ? styles.rowActive : ''}`}>
          {/* Toggle */}
          <button
            className={`${styles.toggle} ${ind.active ? styles.toggleOn : ''}`}
            onClick={() => toggle(ind.id)}
            title={ind.active ? 'Hide' : 'Show'}
          />

          {/* Color dot */}
          <ColorDot
            color={ind.color}
            id={ind.id}
            onChange={c => update(ind.id, { color: c })}
          />

          {/* Label + config */}
          <div className={styles.label} onClick={() => toggle(ind.id)}>
            <span className={styles.typeName}>{ind.type}</span>
            {ind.type !== 'Volume' && ind.type !== 'VWAP' && ind.type !== 'MACD' && ind.period !== undefined && (
              <NumInput value={ind.period} onChange={v => update(ind.id, { period: v })} />
            )}
            {ind.type === 'BB' && (
              <>
                <span className={styles.sep}>×</span>
                <NumInput value={ind.mult ?? 2} min={0.5} max={5} step={0.1} onChange={v => update(ind.id, { mult: v })} />
              </>
            )}
            {ind.type === 'MACD' && (
              <span className={styles.paramGroup}>
                <NumInput value={ind.fast ?? 12} max={100} onChange={v => update(ind.id, { fast: v })} />
                <span className={styles.sep}>/</span>
                <NumInput value={ind.slow ?? 26} max={200} onChange={v => update(ind.id, { slow: v })} />
                <span className={styles.sep}>/</span>
                <NumInput value={ind.signal ?? 9} max={50} onChange={v => update(ind.id, { signal: v })} />
              </span>
            )}
          </div>

          {/* Delete */}
          {showDelete && (
            <button className={styles.delBtn} onClick={() => remove(ind.id)} title="Remove">×</button>
          )}
        </div>

        {/* RSI zone color settings */}
        {ind.type === 'RSI' && ind.active && (
          <div className={styles.rsiZoneRow}>
            <div className={styles.zoneGroup}>
              <span className={styles.zoneLabel}>OB</span>
              <NumInput
                value={ind.obLevel ?? 70}
                min={51} max={99}
                onChange={v => update(ind.id, { obLevel: v })}
              />
              <ColorDot
                color={ind.obColor ?? '#ef4444'}
                id={`${ind.id}-ob`}
                onChange={c => update(ind.id, { obColor: c })}
              />
            </div>
            <span className={styles.zoneSep}>·</span>
            <div className={styles.zoneGroup}>
              <span className={styles.zoneLabel}>OS</span>
              <NumInput
                value={ind.osLevel ?? 30}
                min={1} max={49}
                onChange={v => update(ind.id, { osLevel: v })}
              />
              <ColorDot
                color={ind.osColor ?? '#22c55e'}
                id={`${ind.id}-os`}
                onChange={c => update(ind.id, { osColor: c })}
              />
            </div>
          </div>
        )}
      </>
    )
  }

  return (
    <div className={styles.menu} onClick={e => e.stopPropagation()}>
      {/* Overlays */}
      <div className={styles.section}>
        <div className={styles.sectionHead}>Overlays</div>
        {overlays.map(ind => <Row key={ind.id} ind={ind} />)}
      </div>

      {/* Moving Averages */}
      <div className={styles.section}>
        <div className={styles.sectionHead}>Moving Averages</div>
        {mas.map(ind => <Row key={ind.id} ind={ind} showDelete />)}
        <div className={styles.addRow}>
          <button className={styles.addBtn} onClick={() => addMA('SMA')}>+ SMA</button>
          <button className={styles.addBtn} onClick={() => addMA('EMA')}>+ EMA</button>
        </div>
      </div>

      {/* Oscillators */}
      <div className={styles.section}>
        <div className={styles.sectionHead}>Oscillators</div>
        {oscillators.map(ind => <Row key={ind.id} ind={ind} />)}
      </div>
    </div>
  )
}
