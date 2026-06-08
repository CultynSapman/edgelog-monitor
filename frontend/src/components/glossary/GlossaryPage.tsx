import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  rectSortingStrategy,
  arrayMove,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  getCustomSetupTypes,
  createCustomSetupType,
  listGlossary,
  getGlossaryEntry,
  saveGlossaryEntry,
  deleteGlossaryEntry,
  GlossaryBlock,
} from '../../services/api'

// Replace underscores with spaces for display only — stored keys are unchanged
const displayName = (s: string) => s.replace(/_/g, ' ')
import styles from './GlossaryPage.module.css'

// ── Drawing Canvas ─────────────────────────────────────────────────────────────

const COLORS = ['#1a1a18', '#D85A30', '#1D9E75', '#3b82f6', '#f59e0b', '#a855f7']

interface DrawingCanvasProps {
  content: string
  onChange: (dataUrl: string) => void
}

function DrawingCanvas({ content, onChange }: DrawingCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const last = useRef({ x: 0, y: 0 })
  const initialized = useRef(false)
  const [tool, setTool] = useState<'pen' | 'eraser' | 'green-candle' | 'red-candle'>('pen')
  const [color, setColor] = useState('#1a1a18')
  const [size, setSize] = useState(3)

  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    if (content) {
      const img = new Image()
      img.onload = () => ctx.drawImage(img, 0, 0)
      img.src = content
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const getPos = (e: React.MouseEvent | React.TouchEvent) => {
    const canvas = canvasRef.current!
    const rect = canvas.getBoundingClientRect()
    const sx = canvas.width / rect.width
    const sy = canvas.height / rect.height
    const src = 'touches' in e ? e.touches[0] : e
    return { x: (src.clientX - rect.left) * sx, y: (src.clientY - rect.top) * sy }
  }

  const drawCandle = (pos: { x: number; y: number }, isGreen: boolean) => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!
    const candleColor = isGreen ? '#1D9E75' : '#D85A30'
    const bodyW = size * 10
    const bodyH = size * 14
    const wickH = size * 7
    const wickW = Math.max(1, Math.round(size * 0.7))
    const cx = pos.x
    // For a green candle: close > open so body goes up; red: body goes down
    // Body center is at pos.y; wick extends above and below
    const bodyTop    = pos.y - bodyH / 2
    const bodyBottom = pos.y + bodyH / 2
    ctx.save()
    ctx.fillStyle   = candleColor
    ctx.strokeStyle = candleColor
    ctx.lineWidth   = wickW
    ctx.lineCap     = 'round'
    // Upper wick
    ctx.beginPath()
    ctx.moveTo(cx, bodyTop)
    ctx.lineTo(cx, bodyTop - wickH)
    ctx.stroke()
    // Lower wick
    ctx.beginPath()
    ctx.moveTo(cx, bodyBottom)
    ctx.lineTo(cx, bodyBottom + wickH)
    ctx.stroke()
    // Body
    ctx.fillRect(cx - bodyW / 2, bodyTop, bodyW, bodyH)
    ctx.restore()
    onChange(canvas.toDataURL('image/png'))
  }

  const startDraw = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault()
    const pos = getPos(e)
    if (tool === 'green-candle') { drawCandle(pos, true);  return }
    if (tool === 'red-candle')   { drawCandle(pos, false); return }
    drawing.current = true
    last.current = pos
  }

  const draw = (e: React.MouseEvent | React.TouchEvent) => {
    if (!drawing.current) return
    e.preventDefault()
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!
    const pos = getPos(e)
    ctx.beginPath()
    ctx.moveTo(last.current.x, last.current.y)
    ctx.lineTo(pos.x, pos.y)
    ctx.strokeStyle = tool === 'eraser' ? '#ffffff' : color
    ctx.lineWidth = tool === 'eraser' ? size * 6 : size
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()
    last.current = pos
  }

  const endDraw = () => {
    if (!drawing.current) return
    drawing.current = false
    onChange(canvasRef.current!.toDataURL('image/png'))
  }

  const clear = () => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    onChange(canvas.toDataURL('image/png'))
  }

  return (
    <div className={styles.drawingWrap}>
      <div className={styles.drawingToolbar}>
        <div className={styles.colorRow}>
          {COLORS.map(c => (
            <button
              key={c}
              className={`${styles.colorSwatch} ${color === c && tool === 'pen' ? styles.swatchActive : ''}`}
              style={{ background: c }}
              onClick={() => { setColor(c); setTool('pen') }}
            />
          ))}
        </div>
        <div className={styles.drawingTools}>
          <button
            className={`${styles.drawTool} ${tool === 'pen' ? styles.drawToolActive : ''}`}
            onClick={() => setTool('pen')}
          >✏️</button>
          <button
            className={`${styles.drawTool} ${tool === 'eraser' ? styles.drawToolActive : ''}`}
            onClick={() => setTool('eraser')}
          >⬜</button>
          <button
            title="Green candle stamp"
            className={`${styles.drawTool} ${tool === 'green-candle' ? styles.drawToolActive : ''}`}
            onClick={() => setTool('green-candle')}
          >
            <svg width="14" height="18" viewBox="0 0 14 18" fill="none">
              <line x1="7" y1="0"  x2="7" y2="4"  stroke="#1D9E75" strokeWidth="1.5" strokeLinecap="round"/>
              <rect x="2.5" y="4" width="9" height="10" fill="#1D9E75" rx="0.5"/>
              <line x1="7" y1="14" x2="7" y2="18" stroke="#1D9E75" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </button>
          <button
            title="Red candle stamp"
            className={`${styles.drawTool} ${tool === 'red-candle' ? styles.drawToolActive : ''}`}
            onClick={() => setTool('red-candle')}
          >
            <svg width="14" height="18" viewBox="0 0 14 18" fill="none">
              <line x1="7" y1="0"  x2="7" y2="4"  stroke="#D85A30" strokeWidth="1.5" strokeLinecap="round"/>
              <rect x="2.5" y="4" width="9" height="10" fill="#D85A30" rx="0.5"/>
              <line x1="7" y1="14" x2="7" y2="18" stroke="#D85A30" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </button>
          <select
            className={styles.sizeSelect}
            value={size}
            onChange={e => setSize(Number(e.target.value))}
          >
            <option value={2}>Thin</option>
            <option value={4}>Medium</option>
            <option value={8}>Thick</option>
          </select>
          <button className={styles.clearBtn} onClick={clear}>Clear</button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={1200}
        height={420}
        className={styles.canvas}
        onMouseDown={startDraw}
        onMouseMove={draw}
        onMouseUp={endDraw}
        onMouseLeave={endDraw}
        onTouchStart={startDraw}
        onTouchMove={draw}
        onTouchEnd={endDraw}
      />
    </div>
  )
}

// ── Single Block ───────────────────────────────────────────────────────────────

interface BlockEditorProps {
  block: GlossaryBlock
  onChange: (id: string, content: string) => void
  onDelete: (id: string) => void
  onWidthToggle: (id: string) => void
}

function BlockEditor({ block, onChange, onDelete, onWidthToggle }: BlockEditorProps) {
  const textRef = useRef<HTMLTextAreaElement>(null)

  const handleImagePaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items)
    const imageItem = items.find(i => i.type.startsWith('image/'))
    if (!imageItem) return
    e.preventDefault()
    e.stopPropagation() // prevent global page handler from also firing
    const file = imageItem.getAsFile()
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => onChange(block.id, ev.target?.result as string)
    reader.readAsDataURL(file)
  }

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id })

  const dragStyle: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.45 : undefined,
    zIndex: isDragging ? 10 : undefined,
  }

  // Auto-resize textarea
  useEffect(() => {
    if (textRef.current) {
      textRef.current.style.height = 'auto'
      textRef.current.style.height = `${textRef.current.scrollHeight}px`
    }
  }, [block.content])

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => onChange(block.id, ev.target?.result as string)
    reader.readAsDataURL(file)
  }

  const isHalf = block.width === 'half'

  return (
    <div
      ref={setNodeRef}
      style={dragStyle}
      className={`${styles.block} ${isHalf ? styles.blockHalf : styles.blockFull} ${isDragging ? styles.blockDragging : ''}`}
    >
      <div className={styles.blockControls}>
        {/* Drag handle — only this element triggers dnd-kit */}
        <div
          className={styles.dragHandle}
          {...attributes}
          {...listeners}
          title="Drag to reorder"
        >⠿</div>

        {/* Width toggle */}
        <button
          className={styles.blockBtn}
          onClick={() => onWidthToggle(block.id)}
          title={isHalf ? 'Expand to full width' : 'Shrink to half width'}
        >
          {isHalf ? '⊞' : '⊟'}
        </button>

        <button
          className={`${styles.blockBtn} ${styles.blockDelete}`}
          onClick={() => onDelete(block.id)}
          title="Delete block"
        >✕</button>
      </div>

      {block.type === 'heading' && (
        <input
          className={styles.headingInput}
          value={block.content}
          onChange={e => onChange(block.id, e.target.value)}
          placeholder="Heading…"
        />
      )}

      {block.type === 'text' && (
        <textarea
          ref={textRef}
          className={styles.textInput}
          value={block.content}
          onChange={e => onChange(block.id, e.target.value)}
          placeholder="Write your notes, rules, observations…"
          rows={4}
        />
      )}

      {block.type === 'image' && (
        <div
          className={styles.imageBlock}
          tabIndex={0}
          onPaste={handleImagePaste}
        >
          {block.content ? (
            <div className={styles.imageWrap}>
              <img src={block.content} alt="block" className={styles.blockImage} />
              <label className={styles.replaceBtn}>
                Replace
                <input type="file" accept="image/*" onChange={handleImageUpload} style={{ display: 'none' }} />
              </label>
            </div>
          ) : (
            <label className={styles.imageUploadZone}>
              <span>📷 Click to upload · Ctrl+V to paste</span>
              <input type="file" accept="image/*" onChange={handleImageUpload} style={{ display: 'none' }} />
            </label>
          )}
        </div>
      )}

      {block.type === 'drawing' && (
        <DrawingCanvas
          content={block.content}
          onChange={dataUrl => onChange(block.id, dataUrl)}
        />
      )}
    </div>
  )
}

// ── Add Block Menu ─────────────────────────────────────────────────────────────

const BLOCK_TYPES: { type: GlossaryBlock['type']; label: string; icon: string }[] = [
  { type: 'heading', label: 'Heading',  icon: 'H' },
  { type: 'text',    label: 'Text',     icon: '¶' },
  { type: 'image',   label: 'Image',    icon: '📷' },
  { type: 'drawing', label: 'Drawing',  icon: '✏️' },
]

function AddBlockMenu({ onAdd }: { onAdd: (type: GlossaryBlock['type']) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.addWrap}>
      <button className={styles.addBtn} onClick={() => setOpen(v => !v)}>
        + Add Block
      </button>
      {open && (
        <>
          <div className={styles.addMenu}>
            {BLOCK_TYPES.map(({ type, label, icon }) => (
              <button
                key={type}
                className={styles.addMenuItem}
                onClick={() => { onAdd(type); setOpen(false) }}
              >
                <span className={styles.addMenuIcon}>{icon}</span>
                {label}
              </button>
            ))}
          </div>
          <div className={styles.addMenuBackdrop} onClick={() => setOpen(false)} />
        </>
      )}
    </div>
  )
}

// ── Main Page ──────────────────────────────────────────────────────────────────

export default function GlossaryPage() {
  const qc = useQueryClient()

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  const { data: customTypes } = useQuery({
    queryKey: ['custom-setup-types'],
    queryFn: getCustomSetupTypes,
  })

  const { data: glossaryList } = useQuery({
    queryKey: ['glossary-list'],
    queryFn: listGlossary,
  })

  const [selected, setSelected] = useState<string | null>(null)
  const [blocks, setBlocks] = useState<GlossaryBlock[]>([])
  const [newName, setNewName] = useState('')
  const [addingNew, setAddingNew] = useState(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Stable refs so the global paste listener never becomes stale
  const blocksRef = useRef<GlossaryBlock[]>([])
  const changeBlockRef = useRef<(id: string, content: string) => void>(() => {})

  const knownTypes: string[] = (customTypes ?? []).map((t: { id: string; name: string }) => t.name)
  const glossaryMap = new Map<string, number>(
    (glossaryList ?? []).map((e: { setup_type: string; block_count: number }) => [e.setup_type, e.block_count])
  )
  const glossaryTypes = (glossaryList ?? []).map((e: { setup_type: string }) => e.setup_type) as string[]
  const extraTypes = knownTypes.filter(t => !glossaryMap.has(t))
  const allTypes = [...glossaryTypes, ...extraTypes]

  const { data: entryData } = useQuery({
    queryKey: ['glossary-entry', selected],
    queryFn: () => getGlossaryEntry(selected!),
    enabled: !!selected,
  })

  useEffect(() => {
    if (entryData) setBlocks(entryData.blocks ?? [])
  }, [entryData])

  const saveMutation = useMutation({
    mutationFn: ({ type, blks }: { type: string; blks: GlossaryBlock[] }) =>
      saveGlossaryEntry(type, blks),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['glossary-list'] }),
  })

  const deleteMutation = useMutation({
    mutationFn: (type: string) => deleteGlossaryEntry(type),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['glossary-list'] })
      setSelected(null)
      setBlocks([])
    },
  })

  const updateBlocks = (newBlocks: GlossaryBlock[]) => {
    setBlocks(newBlocks)
    if (!selected) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveMutation.mutate({ type: selected, blks: newBlocks })
    }, 1500)
  }

  const addBlock = (type: GlossaryBlock['type']) => {
    const block: GlossaryBlock = { id: crypto.randomUUID(), type, content: '' }
    updateBlocks([...blocks, block])
  }

  const changeBlock = (id: string, content: string) => {
    updateBlocks(blocks.map(b => b.id === id ? { ...b, content } : b))
  }

  // Keep refs in sync so the global paste handler always sees fresh state
  useEffect(() => { blocksRef.current = blocks }, [blocks])
  useEffect(() => { changeBlockRef.current = changeBlock })

  // Global paste handler: catches Ctrl+V when no specific image block is focused.
  // Routes the image to the first empty image block, falling back to the first image block.
  useEffect(() => {
    if (!selected) return
    const handler = (e: ClipboardEvent) => {
      const active = document.activeElement
      if (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') return
      const items = Array.from(e.clipboardData?.items ?? [])
      const imageItem = items.find(i => i.type.startsWith('image/'))
      if (!imageItem) return
      const current = blocksRef.current
      const target = current.find(b => b.type === 'image' && !b.content)
        ?? current.find(b => b.type === 'image')
      if (!target) return
      e.preventDefault()
      const file = imageItem.getAsFile()
      if (!file) return
      const reader = new FileReader()
      reader.onload = ev => changeBlockRef.current(target.id, ev.target?.result as string)
      reader.readAsDataURL(file)
    }
    window.addEventListener('paste', handler)
    return () => window.removeEventListener('paste', handler)
  }, [selected]) // only re-bind when the selected entry changes

  const deleteBlock = (id: string) => {
    updateBlocks(blocks.filter(b => b.id !== id))
  }

  const handleWidthToggle = (id: string) => {
    updateBlocks(blocks.map(b =>
      b.id === id ? { ...b, width: b.width === 'half' ? undefined : 'half' } : b
    ))
  }

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (over && active.id !== over.id) {
      const oldIndex = blocks.findIndex(b => b.id === active.id)
      const newIndex = blocks.findIndex(b => b.id === over.id)
      updateBlocks(arrayMove(blocks, oldIndex, newIndex))
    }
  }

  const selectType = (type: string) => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    setSelected(type)
    setBlocks([])
  }

  const handleAddNew = () => {
    const name = newName.trim()
    if (!name) return
    setNewName('')
    setAddingNew(false)
    // Register as a setup type so it shows in Chart Studies / Watchlist dropdowns
    createCustomSetupType(name)
      .catch(() => {}) // silently ignore if it already exists
      .finally(() => {
        qc.invalidateQueries({ queryKey: ['study-options'] })
        qc.invalidateQueries({ queryKey: ['custom-setup-types'] })
      })
    selectType(name)
  }

  return (
    <div className={styles.page}>
      {/* ── Sidebar ── */}
      <div className={styles.sidebar}>
        <div className={styles.sidebarHeader}>Setup Glossary</div>

        <div className={styles.typeList}>
          {allTypes.map(t => (
            <button
              key={t}
              className={`${styles.typeItem} ${selected === t ? styles.typeItemActive : ''}`}
              onClick={() => selectType(t)}
            >
              <span className={styles.typeName}>{displayName(t)}</span>
              {glossaryMap.has(t) && glossaryMap.get(t)! > 0 && (
                <span className={styles.blockBadge}>{glossaryMap.get(t)}</span>
              )}
            </button>
          ))}
        </div>

        {addingNew ? (
          <div className={styles.newTypeRow}>
            <input
              className={styles.newTypeInput}
              value={newName}
              onChange={e => setNewName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleAddNew(); if (e.key === 'Escape') setAddingNew(false) }}
              placeholder="Setup name…"
              autoFocus
            />
            <button className={styles.newTypeConfirm} onClick={handleAddNew}>Add</button>
          </div>
        ) : (
          <button className={styles.newTypeBtn} onClick={() => setAddingNew(true)}>
            + New Entry
          </button>
        )}
      </div>

      {/* ── Editor ── */}
      <div className={styles.editor}>
        {!selected ? (
          <div className={styles.emptyState}>
            <div className={styles.emptyIcon}>📖</div>
            <div className={styles.emptyTitle}>Setup Glossary</div>
            <div className={styles.emptyDesc}>
              Select a setup type to write your rules, notes, and example charts.
            </div>
          </div>
        ) : (
          <>
            <div className={styles.editorHeader}>
              <h1 className={styles.editorTitle}>{displayName(selected)}</h1>
              <div className={styles.editorHeaderActions}>
                {saveMutation.isPending && (
                  <span className={styles.savingLabel}>Saving…</span>
                )}
                <button
                  className={styles.deleteEntryBtn}
                  onClick={() => {
                    if (confirm(`Delete glossary entry for "${displayName(selected)}"?`)) {
                      deleteMutation.mutate(selected)
                    }
                  }}
                  title="Delete this glossary entry"
                >
                  Delete entry
                </button>
              </div>
            </div>

            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={blocks.map(b => b.id)}
                strategy={rectSortingStrategy}
              >
                <div className={styles.blockList}>
                  {blocks.map(block => (
                    <BlockEditor
                      key={block.id}
                      block={block}
                      onChange={changeBlock}
                      onDelete={deleteBlock}
                      onWidthToggle={handleWidthToggle}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>

            <AddBlockMenu onAdd={addBlock} />
          </>
        )}
      </div>
    </div>
  )
}
