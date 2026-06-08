import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { listApiKeys, setApiKey, clearApiKey, type ProviderKeyInfo } from '../../services/api'

const SOURCE_LABEL: Record<string, string> = { db: 'Saved', env: '.env', unset: 'Not set' }
const SOURCE_COLOR: Record<string, string> = {
  db: 'var(--green)',
  env: 'var(--text-secondary)',
  unset: 'var(--text-tertiary)',
}

function ProviderRow({ p }: { p: ProviderKeyInfo }) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [secondary, setSecondary] = useState('')

  const save = useMutation({
    mutationFn: () => setApiKey(p.provider, value, secondary),
    onSuccess: () => {
      setEditing(false); setValue(''); setSecondary('')
      qc.invalidateQueries({ queryKey: ['api-keys'] })
    },
  })

  const clear = useMutation({
    mutationFn: () => clearApiKey(p.provider),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-keys'] }),
  })

  const inputStyle: React.CSSProperties = {
    flex: 1, padding: '4px 8px', borderRadius: 4, border: '1px solid var(--border-md)',
    background: 'var(--bg-tertiary)', color: 'var(--text-primary)', outline: 'none',
    fontSize: 12, fontFamily: 'var(--font-mono)',
  }
  const btnStyle: React.CSSProperties = {
    padding: '4px 12px', borderRadius: 4, border: '0.5px solid var(--border-md)',
    background: 'transparent', color: 'var(--text-secondary)', fontSize: 12, cursor: 'pointer',
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingBottom: 10, borderBottom: '0.5px solid var(--border-sm)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{p.label}</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {p.configured && (
            <code style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>{p.masked}</code>
          )}
          <span style={{ fontSize: 10, fontWeight: 500, letterSpacing: '0.04em', textTransform: 'uppercase', color: SOURCE_COLOR[p.source] }}>
            {SOURCE_LABEL[p.source]}
          </span>
          {!editing && (
            <button style={btnStyle} onClick={() => setEditing(true)}>
              {p.source === 'db' ? 'Update' : 'Add key'}
            </button>
          )}
          {p.source === 'db' && (
            <button style={{ ...btnStyle, color: 'var(--red)' }} onClick={() => clear.mutate()} disabled={clear.isPending}>
              Clear
            </button>
          )}
        </span>
      </div>

      {editing && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {p.hint && (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>{p.hint}</div>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="password" autoComplete="off" placeholder={p.primary_label || 'API key'} value={value}
              onChange={e => setValue(e.target.value)} style={inputStyle}
            />
          </div>
          {p.has_secondary && (
            <input
              type="password" autoComplete="off" placeholder={p.secondary_label || 'API secret'} value={secondary}
              onChange={e => setSecondary(e.target.value)} style={inputStyle}
            />
          )}
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <button style={btnStyle} onClick={() => { setEditing(false); setValue(''); setSecondary('') }}>Cancel</button>
            <button
              style={{ ...btnStyle, color: 'var(--green)', borderColor: 'var(--green)' }}
              onClick={() => save.mutate()}
              disabled={!value.trim() || save.isPending}
            >
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

interface ApiKeysCardProps {
  category?: 'data' | 'notification'
  title?: string
  description?: React.ReactNode
  footer?: React.ReactNode
}

export default function ApiKeysCard({
  category = 'data',
  title = 'Data Provider API Keys',
  description,
  footer,
}: ApiKeysCardProps) {
  const { data, isLoading } = useQuery({ queryKey: ['api-keys'], queryFn: listApiKeys })
  const rows = (data?.providers ?? []).filter(p => p.category === category)

  const defaultDesc = (
    <>Keys saved here are stored encrypted and override any value in <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>.env</code>.
      The provider router uses whatever keys are present and falls back gracefully when one is missing or rate-limited.</>
  )

  return (
    <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: 14, fontWeight: 500 }}>{title}</div>
      <p style={{ fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.5, margin: 0 }}>
        {description ?? defaultDesc}
      </p>
      {isLoading && <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Loading…</span>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {rows.map(p => <ProviderRow key={p.provider} p={p} />)}
      </div>
      {footer}
    </div>
  )
}
