import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { format, addDays } from 'date-fns'
import {
  getWatchlist, addWatchlistItem, updateWatchlistItem, deleteWatchlistItem, getStudyOptions,
  getWatchlists, createWatchlist, deleteWatchlist, getWatchlistItems, addWatchlistItemToList,
  generateAlerts, importWatchlistXlsx, updateWatchlist, getLiveRecorderStatus,
} from '../../services/api'
import styles from './WatchlistPage.module.css'

interface WatchItem {
  id: string
  target_date: string | null
  symbol: string
  setup_type: string
  notes: string
  created_at: string
}

function WatchCard({ item }: { item: WatchItem }) {
  const qc = useQueryClient()
  const [notes, setNotes] = useState(item.notes || '')

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['watchlist'] })
    qc.invalidateQueries({ queryKey: ['watchlist-items'] })
    qc.invalidateQueries({ queryKey: ['watchlists'] })
  }

  const updateMutation = useMutation({
    mutationFn: (data: { notes?: string }) => updateWatchlistItem(item.id, data),
    onSuccess: invalidate,
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteWatchlistItem(item.id),
    onSuccess: invalidate,
  })

  useEffect(() => { setNotes(item.notes || '') }, [item.notes])

  // Debounce save notes
  useEffect(() => {
    if (notes === item.notes) return
    const t = setTimeout(() => { updateMutation.mutate({ notes }) }, 600)
    return () => clearTimeout(t)
  }, [notes, item.notes])

  return (
    <div className={`card ${styles.card}`}>
      <div className={styles.cardHeader}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <span className={styles.symbol}>{item.symbol}</span>
          {item.setup_type && <span className={styles.setupTag}>{item.setup_type.replace(/_/g, ' ')}</span>}
        </div>
        <button className={styles.deleteBtn} onClick={() => deleteMutation.mutate()} title="Remove from watchlist">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <textarea
        className={styles.textarea}
        placeholder="What are you looking for?"
        value={notes}
        onChange={e => setNotes(e.target.value)}
      />
    </div>
  )
}

function CompactChip({ item }: { item: WatchItem }) {
  const qc = useQueryClient()
  const deleteMutation = useMutation({
    mutationFn: () => deleteWatchlistItem(item.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['watchlist'] })
      qc.invalidateQueries({ queryKey: ['watchlist-items'] })
      qc.invalidateQueries({ queryKey: ['watchlists'] })
    },
  })
  return (
    <div className={styles.chip}>
      <span className={styles.chipSymbol}>{item.symbol}</span>
      {item.setup_type && <span className={styles.setupTag}>{item.setup_type.replace(/_/g, ' ')}</span>}
      <button className={styles.chipDelete} onClick={() => deleteMutation.mutate()} title="Remove">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M18 6L6 18M6 6l12 12"/></svg>
      </button>
    </div>
  )
}

const tabStyle = (active: boolean): React.CSSProperties => ({
  padding: '6px 14px',
  borderRadius: 6,
  border: '1px solid var(--border-md, var(--border))',
  background: active ? 'var(--bg-tertiary)' : 'transparent',
  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
  fontWeight: active ? 600 : 400,
  fontSize: 13,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
})

export default function WatchlistPage() {
  const qc = useQueryClient()
  const [activeTab, setActiveTab] = useState<string>('daily')  // 'daily' | listId
  const [targetDate, setTargetDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [newSymbol, setNewSymbol] = useState('')
  const [newSetupType, setNewSetupType] = useState('')
  const [showNewList, setShowNewList] = useState(false)
  const [newListName, setNewListName] = useState('')
  const [genAlert, setGenAlert] = useState<{ busy: boolean; msg: string }>({ busy: false, msg: '' })
  const [importStatus, setImportStatus] = useState<{ busy: boolean; msg: string }>({ busy: false, msg: '' })
  const [compact, setCompact] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const { data: optionsData } = useQuery({ queryKey: ['study-options'], queryFn: getStudyOptions })
  const { data: lists } = useQuery({ queryKey: ['watchlists'], queryFn: getWatchlists })

  const isDaily = activeTab === 'daily'
  const activeList = lists?.find(l => l.id === activeTab)

  const { data: dailyItems, isLoading: dailyLoading } = useQuery({
    queryKey: ['watchlist', targetDate],
    queryFn: () => getWatchlist(targetDate),
    enabled: isDaily,
  })
  const { data: listItems, isLoading: listLoading } = useQuery({
    queryKey: ['watchlist-items', activeTab],
    queryFn: () => getWatchlistItems(activeTab),
    enabled: !isDaily,
  })

  const items: WatchItem[] | undefined = isDaily ? dailyItems : listItems
  const isLoading = isDaily ? dailyLoading : listLoading

  const addMutation = useMutation({
    mutationFn: (data: { symbol: string; setup_type: string }) =>
      isDaily
        ? addWatchlistItem({ target_date: targetDate, symbol: data.symbol, setup_type: data.setup_type, notes: '' })
        : addWatchlistItemToList(activeTab, { symbol: data.symbol, setup_type: data.setup_type, notes: '' }),
    onSuccess: () => {
      setNewSymbol('')
      setNewSetupType('')
      qc.invalidateQueries({ queryKey: ['watchlist'] })
      qc.invalidateQueries({ queryKey: ['watchlist-items'] })
      qc.invalidateQueries({ queryKey: ['watchlists'] })
    },
  })

  const createListMutation = useMutation({
    mutationFn: (name: string) => createWatchlist(name),
    onSuccess: (created: { id?: string }) => {
      setNewListName('')
      setShowNewList(false)
      qc.invalidateQueries({ queryKey: ['watchlists'] })
      if (created?.id) setActiveTab(created.id)
    },
  })

  const deleteListMutation = useMutation({
    mutationFn: (id: string) => deleteWatchlist(id),
    onSuccess: () => {
      setActiveTab('daily')
      qc.invalidateQueries({ queryKey: ['watchlists'] })
    },
  })

  // Background "Live" recording: keep this list's symbols streaming so the recorder
  // buffers them for the gap-fill / navigation continuity.
  const liveMutation = useMutation({
    mutationFn: ({ id, live }: { id: string; live: boolean }) => updateWatchlist(id, { live }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['watchlists'] })
      qc.invalidateQueries({ queryKey: ['live-recorder-status'] })
    },
  })
  const { data: liveStatus } = useQuery({
    queryKey: ['live-recorder-status'],
    queryFn: getLiveRecorderStatus,
    refetchInterval: 30_000,
  })

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newSymbol.trim()) return
    addMutation.mutate({ symbol: newSymbol.trim(), setup_type: newSetupType })
  }

  const allSetups = [
    ...(optionsData?.setup_types || []),
    ...(optionsData?.custom_setup_types?.map((c: any) => c.name) || []),
  ]

  async function handleImportXlsx(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setImportStatus({ busy: true, msg: '' })
    try {
      const res = await importWatchlistXlsx(file)
      const total = res.created.reduce((s, l) => s + l.item_count, 0)
      setImportStatus({ busy: false, msg: `✓ Imported ${res.created.length} list${res.created.length !== 1 ? 's' : ''} (${total} tickers)` })
      qc.invalidateQueries({ queryKey: ['watchlists'] })
      if (res.created[0]?.id) setActiveTab(res.created[0].id)
    } catch (e: any) {
      const d = e?.response?.data?.detail
      setImportStatus({ busy: false, msg: d ? String(d).slice(0, 80) : 'Import failed' })
    }
    setTimeout(() => setImportStatus(s => ({ ...s, msg: '' })), 6000)
  }

  async function handleGenerateAlerts() {
    setGenAlert({ busy: true, msg: '' })
    try {
      const res = await generateAlerts(isDaily ? { date: targetDate } : { watchlist_id: activeTab })
      setGenAlert({ busy: false, msg: res.count > 0 ? `✓ Created ${res.count} alert${res.count !== 1 ? 's' : ''}` : (res.message || 'No actionable notes') })
    } catch (e: any) {
      const d = e?.response?.data?.detail
      setGenAlert({ busy: false, msg: d ? String(d).slice(0, 80) : 'Failed — is Ollama running?' })
    }
    setTimeout(() => setGenAlert(g => ({ ...g, msg: '' })), 6000)
  }

  return (
    <div className={styles.container}>
      {/* List tabs */}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
        <button style={tabStyle(isDaily)} onClick={() => setActiveTab('daily')}>Daily</button>
        {lists?.filter(l => l.kind === 'static').map(l => (
          <button key={l.id} style={tabStyle(activeTab === l.id)} onClick={() => setActiveTab(l.id)}>
            {l.name} <span style={{ opacity: 0.6 }}>{l.item_count}</span>
          </button>
        ))}
        {showNewList ? (
          <input
            autoFocus
            className={styles.symbolInput}
            style={{ width: 140 }}
            placeholder="List name…"
            value={newListName}
            onChange={e => setNewListName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && newListName.trim()) createListMutation.mutate(newListName.trim())
              if (e.key === 'Escape') { setShowNewList(false); setNewListName('') }
            }}
            onBlur={() => { if (!newListName.trim()) setShowNewList(false) }}
          />
        ) : (
          <button style={{ ...tabStyle(false), color: 'var(--text-tertiary)' }} onClick={() => setShowNewList(true)}>
            + New list
          </button>
        )}
        <input ref={fileInputRef} type="file" accept=".xlsx" style={{ display: 'none' }} onChange={handleImportXlsx} />
        <button
          style={{ ...tabStyle(false), color: 'var(--text-tertiary)', marginLeft: 4 }}
          onClick={() => fileInputRef.current?.click()}
          disabled={importStatus.busy}
          title="Import tickers from .xlsx (one sheet = one list)"
        >
          {importStatus.busy ? 'Importing…' : '↑ Import .xlsx'}
        </button>
        {importStatus.msg && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{importStatus.msg}</span>}
      </div>

      <div className={styles.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <h1 style={{ fontSize: 24, fontWeight: 600 }}>
            {isDaily ? 'Daily Watchlist' : (activeList?.name ?? 'Watchlist')}
          </h1>
          <button
            onClick={handleGenerateAlerts}
            disabled={genAlert.busy}
            title="LLM reads notes → price alerts"
            style={{ padding: '6px 12px', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 4, fontSize: 13, cursor: genAlert.busy ? 'default' : 'pointer', color: 'var(--text-primary)', opacity: genAlert.busy ? 0.6 : 1 }}
          >
            {genAlert.busy ? 'Generating…' : '🔔 Generate alerts'}
          </button>
          {genAlert.msg && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{genAlert.msg}</span>}
          {activeList && !isDaily && (
            <button
              onClick={() => liveMutation.mutate({ id: activeList.id, live: !activeList.live })}
              disabled={liveMutation.isPending}
              title={activeList.live
                ? 'Streaming this list in the background for the live gap-fill — click to stop'
                : 'Keep this list’s symbols streaming in the background so the chart stays continuous (no 15-min gap) when you return to a ticker'}
              style={{
                padding: '6px 12px', borderRadius: 4, fontSize: 13, cursor: liveMutation.isPending ? 'default' : 'pointer',
                border: '1px solid ' + (activeList.live ? '#16a34a' : 'var(--border)'),
                background: activeList.live ? 'rgba(22,163,74,0.15)' : 'var(--bg-secondary)',
                color: activeList.live ? '#16a34a' : 'var(--text-primary)',
              }}
            >
              {activeList.live ? '● Live' : '○ Go Live'}
            </button>
          )}
          {liveStatus?.enabled && liveStatus.count > 0 && (
            <span
              style={{ fontSize: 12, color: liveStatus.truncated ? '#d97706' : 'var(--text-tertiary)' }}
              title={`${liveStatus.count} symbol(s) streaming in the background (cap ${liveStatus.cap}); ${liveStatus.buffered_symbols} buffering`}
            >
              {liveStatus.truncated ? `⚠ warm set full ${liveStatus.count}/${liveStatus.cap}` : `${liveStatus.count}/${liveStatus.cap} live`}
            </span>
          )}
          <button
            onClick={() => setCompact(c => !c)}
            title={compact ? 'Show notes' : 'Hide notes'}
            style={{ padding: '6px 12px', background: compact ? 'var(--bg-tertiary)' : 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 4, fontSize: 13, cursor: 'pointer', color: 'var(--text-primary)' }}
          >
            {compact ? '⊞ Expand' : '⊟ Compact'}
          </button>
        </div>
        {isDaily ? (
          <div className={styles.datePicker}>
            <button
              style={{ padding: '6px 12px', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 4, fontSize: 13, cursor: 'pointer', color: 'var(--text-primary)' }}
              onClick={() => setTargetDate(format(addDays(new Date(), 1), 'yyyy-MM-dd'))}
            >
              Tomorrow
            </button>
            <input
              type="date"
              className={styles.dateInput}
              value={targetDate}
              onChange={e => setTargetDate(e.target.value)}
            />
          </div>
        ) : activeList ? (
          <button
            className={styles.deleteBtn}
            style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, padding: '6px 10px' }}
            onClick={() => { if (confirm(`Delete watchlist "${activeList.name}"?`)) deleteListMutation.mutate(activeList.id) }}
            title="Delete this watchlist"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
            Delete list
          </button>
        ) : null}
      </div>

      <form className={styles.addForm} onSubmit={handleAdd}>
        <input
          className={styles.symbolInput}
          placeholder="TICKER"
          value={newSymbol}
          onChange={e => setNewSymbol(e.target.value)}
          autoFocus
        />
        <select
          className={styles.selectInput}
          value={newSetupType}
          onChange={e => setNewSetupType(e.target.value)}
        >
          <option value="">No Setup Tag</option>
          {allSetups.filter(Boolean).map(s => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
        </select>
        <button className={styles.addBtn} type="submit" disabled={!newSymbol.trim() || addMutation.isPending}>
          {addMutation.isPending ? 'Adding...' : isDaily ? 'Add to Watchlist' : `Add to ${activeList?.name ?? 'List'}`}
        </button>
      </form>

      {isLoading ? (
        <div style={{ color: 'var(--text-tertiary)' }}>Loading watchlist...</div>
      ) : items?.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '64px 0', color: 'var(--text-tertiary)' }}>
          {isDaily
            ? `No tickers on the watch for ${format(new Date(targetDate), 'MMM d, yyyy')}.`
            : 'No tickers in this list yet.'}
        </div>
      ) : compact ? (
        <div className={styles.compactList}>
          {items?.map((item: WatchItem) => (
            <CompactChip key={item.id} item={item} />
          ))}
        </div>
      ) : (
        <div className={styles.grid}>
          {items?.map((item: WatchItem) => (
            <WatchCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  )
}
