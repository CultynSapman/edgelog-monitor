import styles from './DrawingToolbar.module.css'

export type DrawingTool = 'select' | 'hline' | 'segment' | 'ray' | 'rect' | 'text' | 'measure' | 'position_long' | 'position_short' | 'fibonacci'

interface Props {
  activeTool: DrawingTool
  onToolChange: (tool: DrawingTool) => void
}

const TOOL_GROUPS = [
  {
    title: 'Selection',
    tools: [
      { id: 'select', label: 'Select', icon: '↖' },
    ]
  },
  {
    title: 'Lines & Shapes',
    tools: [
      { id: 'hline', label: 'Horizontal Line', icon: '—' },
      { id: 'segment', label: 'Segment', icon: '╱' },
      { id: 'ray', label: 'Ray', icon: '→' },
      { id: 'rect', label: 'Rectangle', icon: '▭' },
    ]
  },
  {
    title: 'Fibonacci',
    tools: [
      { id: 'fibonacci', label: 'Fibonacci Retracement', icon: 'F' }, // Using simple text or icons
    ]
  },
  {
    title: 'Measurement & Prediction',
    tools: [
      { id: 'position_long', label: 'Long Position', icon: '📈' },
      { id: 'position_short', label: 'Short Position', icon: '📉' },
      { id: 'measure', label: 'Measure Ruler', icon: '📏' },
    ]
  },
  {
    title: 'Annotation',
    tools: [
      { id: 'text', label: 'Text', icon: 'T' },
    ]
  }
]

export default function DrawingToolbar({ activeTool, onToolChange }: Props) {
  return (
    <div className={styles.toolbar}>
      {TOOL_GROUPS.map((group, idx) => (
        <div key={idx} className={styles.group}>
          {group.tools.map(t => (
            <button
              key={t.id}
              data-tooltip={t.label}
              className={`${styles.toolBtn} ${activeTool === t.id ? styles.active : ''}`}
              onClick={() => onToolChange(t.id as DrawingTool)}
            >
              {t.icon}
            </button>
          ))}
          {idx < TOOL_GROUPS.length - 1 && <div className={styles.divider} />}
        </div>
      ))}
    </div>
  )
}
