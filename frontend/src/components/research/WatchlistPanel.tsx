import { useState, useRef, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  getWatchlist, addWatchlistItem, updateWatchlistItem, deleteWatchlistItem,
  getWatchlists, createWatchlist, deleteWatchlist, getWatchlistItems, addWatchlistItemToList,
  generateAlerts,
} from '../../services/api'
import styles from './WatchlistPanel.module.css'

interface Props {
  selectedSymbol: string | null
  onSymbolSelect: (symbol: string) => void
}

// Reads the list's notes via the LLM and creates price alerts.
function GenerateAlertsButton({ src }: { src: { watchlist_id?: string; date?: string } }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  async function run() {
    setBusy(true); setMsg('')
    try {
      const res = await generateAlerts(src)
      setMsg(res.count > 0 ? `✓ Created ${res.count} alert${res.count !== 1 ? 's' : ''}` : (res.message || 'No actionable notes'))
    } catch (e: any) {
      const d = e?.response?.data?.detail
      setMsg(d ? String(d).slice(0, 80) : 'Failed — is Ollama running?')
    } finally {
      setBusy(false)
      setTimeout(() => setMsg(''), 6000)
    }
  }
  return (
    <div className={styles.genAlertRow}>
      <button className={styles.genAlertBtn} onClick={run} disabled={busy} title="LLM reads notes → price alerts">
        {busy ? 'Generating…' : '🔔 Generate alerts'}
      </button>
      {msg && <span className={styles.genAlertMsg}>{msg}</span>}
    </div>
  )
}

function today() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ── Daily watchlist ────────────────────────────────────────────────────────────
function DailyList({ selectedSymbol, onSymbolSelect, compact }: Props & { compact: boolean }) {
  const queryClient = useQueryClient()
  const todayStr = today()

  const { data: items = [] } = useQuery({
    queryKey: ['watchlist', todayStr],
    queryFn: () => getWatchlist(todayStr),
  })

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['watchlist', todayStr] })
    queryClient.invalidateQueries({ queryKey: ['watchlists'] })
  }

  const addMutation = useMutation({
    mutationFn: (symbol: string) =>
      addWatchlistItem({ target_date: todayStr, symbol: symbol.toUpperCase(), setup_type: '', notes: '' }),
    onSuccess: invalidate,
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, notes }: { id: string; notes: string }) => updateWatchlistItem(id, { notes }),
    onSuccess: invalidate,
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteWatchlistItem(id),
    onSuccess: invalidate,
  })

  const [addInput, setAddInput] = useState('')
  const debounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  function handleNotesChange(id: string, notes: string) {
    clearTimeout(debounceTimers.current[id])
    debounceTimers.current[id] = setTimeout(() => updateMutation.mutate({ id, notes }), 600)
  }

  function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    const sym = addInput.trim()
    if (!sym) return
    addMutation.mutate(sym)
    setAddInput('')
  }

  return (
    <>
      <div className={styles.subHeader}>Today — {todayStr}</div>
      <div className={styles.list}>
        {items.map((item: any) => (
          <div key={item.id} className={`${styles.item} ${selectedSymbol === item.symbol ? styles.selected : ''}`}>
            <div className={styles.itemTop}>
              <button className={styles.symbolBtn} onClick={() => onSymbolSelect(item.symbol)}>
                {item.symbol}
              </button>
              <button className={styles.deleteBtn} onClick={() => deleteMutation.mutate(item.id)} title="Remove">×</button>
            </div>
            {!compact && (
              <textarea
                className={styles.notes}
                defaultValue={item.notes ?? ''}
                placeholder="Notes..."
                rows={2}
                onChange={e => handleNotesChange(item.id, e.target.value)}
              />
            )}
          </div>
        ))}
        {items.length === 0 && <div className={styles.empty}>No symbols for today</div>}
      </div>
      <GenerateAlertsButton src={{ date: todayStr }} />
      <form className={styles.addForm} onSubmit={handleAdd}>
        <input
          className={styles.addInput}
          placeholder="+ Add symbol"
          value={addInput}
          onChange={e => setAddInput(e.target.value.toUpperCase())}
        />
        <button type="submit" className={styles.addBtn}>Add</button>
      </form>
    </>
  )
}

// ── A named (static) watchlist, server-backed ─────────────────────────────────
function StaticList({ listId, listName, selectedSymbol, onSymbolSelect, compact }: Props & { listId: string; listName: string; compact: boolean }) {
  const queryClient = useQueryClient()

  const { data: items = [] } = useQuery({
    queryKey: ['watchlist-items', listId],
    queryFn: () => getWatchlistItems(listId),
  })

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['watchlist-items', listId] })
    queryClient.invalidateQueries({ queryKey: ['watchlists'] })
  }

  const addMutation = useMutation({
    mutationFn: (symbol: string) => addWatchlistItemToList(listId, { symbol: symbol.toUpperCase() }),
    onSuccess: invalidate,
  })
  const updateMutation = useMutation({
    mutationFn: ({ id, notes }: { id: string; notes: string }) => updateWatchlistItem(id, { notes }),
    onSuccess: invalidate,
  })
  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteWatchlistItem(id),
    onSuccess: invalidate,
  })
  const deleteListMutation = useMutation({
    mutationFn: () => deleteWatchlist(listId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['watchlists'] }),
  })

  const [addInput, setAddInput] = useState('')
  const debounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  function handleNotesChange(id: string, notes: string) {
    clearTimeout(debounceTimers.current[id])
    debounceTimers.current[id] = setTimeout(() => updateMutation.mutate({ id, notes }), 600)
  }

  function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    const sym = addInput.trim()
    if (!sym) return
    addMutation.mutate(sym)
    setAddInput('')
  }

  return (
    <>
      <div className={styles.subHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span>{listName} — {items.length} symbol{items.length !== 1 ? 's' : ''}</span>
        <button
          className={styles.deleteBtn}
          title="Delete this watchlist"
          onClick={() => { if (confirm(`Delete watchlist "${listName}"?`)) deleteListMutation.mutate() }}
        >
          🗑
        </button>
      </div>
      <div className={styles.list}>
        {items.map((item: any) => (
          <div key={item.id} className={`${styles.item} ${selectedSymbol === item.symbol ? styles.selected : ''}`}>
            <div className={styles.itemTop}>
              <button className={styles.symbolBtn} onClick={() => onSymbolSelect(item.symbol)}>
                {item.symbol}
              </button>
              <button className={styles.deleteBtn} onClick={() => deleteMutation.mutate(item.id)} title="Remove">×</button>
            </div>
            {!compact && (
              <textarea
                className={styles.notes}
                defaultValue={item.notes ?? ''}
                placeholder="Notes..."
                rows={2}
                onChange={e => handleNotesChange(item.id, e.target.value)}
              />
            )}
          </div>
        ))}
        {items.length === 0 && <div className={styles.empty}>No symbols yet</div>}
      </div>
      <GenerateAlertsButton src={{ watchlist_id: listId }} />
      <form className={styles.addForm} onSubmit={handleAdd}>
        <input
          className={styles.addInput}
          placeholder="+ Add symbol"
          value={addInput}
          onChange={e => setAddInput(e.target.value.toUpperCase())}
        />
        <button type="submit" className={styles.addBtn}>Add</button>
      </form>
    </>
  )
}

// ── Main panel ─────────────────────────────────────────────────────────────────
export default function WatchlistPanel({ selectedSymbol, onSymbolSelect }: Props) {
  const queryClient = useQueryClient()
  const [active, setActive] = useState<string>('daily')  // 'daily' | listId
  const [showNew, setShowNew] = useState(false)
  const [newName, setNewName] = useState('')
  const [compact, setCompact] = useState(false)

  const { data: lists = [] } = useQuery({ queryKey: ['watchlists'], queryFn: getWatchlists })
  const staticLists = lists.filter(l => l.kind === 'static')

  const createMutation = useMutation({
    mutationFn: (name: string) => createWatchlist(name),
    onSuccess: (created: { id?: string }) => {
      setNewName('')
      setShowNew(false)
      queryClient.invalidateQueries({ queryKey: ['watchlists'] })
      if (created?.id) setActive(created.id)
    },
  })

  // One-time migration: fold the old localStorage "Fixed" list into a server-side named list.
  useEffect(() => {
    if (localStorage.getItem('research-fixed-migrated')) return
    let legacy: { symbol: string; notes: string }[] = []
    try { legacy = JSON.parse(localStorage.getItem('research-fixed-watchlist') ?? '[]') } catch { /* ignore */ }
    if (legacy.length === 0) { localStorage.setItem('research-fixed-migrated', '1'); return }
    ;(async () => {
      try {
        const created = await createWatchlist('Fixed')
        for (const it of legacy) {
          try { await addWatchlistItemToList(created.id, { symbol: it.symbol, notes: it.notes }) } catch { /* skip */ }
        }
        localStorage.setItem('research-fixed-migrated', '1')
        localStorage.removeItem('research-fixed-watchlist')
        queryClient.invalidateQueries({ queryKey: ['watchlists'] })
      } catch { /* backend not ready — retry next mount */ }
    })()
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  // If the active list was deleted, fall back to Daily.
  useEffect(() => {
    if (active !== 'daily' && lists.length > 0 && !lists.some(l => l.id === active)) {
      setActive('daily')
    }
  }, [lists, active])

  const activeList = staticLists.find(l => l.id === active)

  return (
    <div className={styles.panel}>
      <div className={styles.subTabs} style={{ flexWrap: 'wrap' }}>
        <button
          className={`${styles.subTab} ${active === 'daily' ? styles.subTabActive : ''}`}
          onClick={() => setActive('daily')}
        >
          Daily
        </button>
        {staticLists.map(l => (
          <button
            key={l.id}
            className={`${styles.subTab} ${active === l.id ? styles.subTabActive : ''}`}
            onClick={() => setActive(l.id)}
          >
            {l.name} {l.item_count > 0 && <span style={{ opacity: 0.55 }}>{l.item_count}</span>}
          </button>
        ))}
        {showNew ? (
          <input
            autoFocus
            className={styles.addInput}
            style={{ width: 110 }}
            placeholder="List name…"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && newName.trim()) createMutation.mutate(newName.trim())
              if (e.key === 'Escape') { setShowNew(false); setNewName('') }
            }}
            onBlur={() => { if (!newName.trim()) setShowNew(false) }}
          />
        ) : (
          <button className={styles.subTab} onClick={() => setShowNew(true)} title="New watchlist">+</button>
        )}
        <button
          className={styles.subTab}
          onClick={() => setCompact(c => !c)}
          title={compact ? 'Show notes' : 'Hide notes'}
          style={{ flex: 'none', paddingLeft: 10, paddingRight: 10, color: compact ? 'var(--text-primary)' : undefined }}
        >
          {compact ? '⊞' : '⊟'}
        </button>
      </div>
      {active === 'daily'
        ? <DailyList selectedSymbol={selectedSymbol} onSymbolSelect={onSymbolSelect} compact={compact} />
        : <StaticList
            listId={active}
            listName={activeList?.name ?? 'List'}
            selectedSymbol={selectedSymbol}
            onSymbolSelect={onSymbolSelect}
            compact={compact}
          />
      }
    </div>
  )
}
