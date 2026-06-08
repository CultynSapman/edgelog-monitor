import { useState } from 'react'
import { testPush } from '../../services/api'

export default function TestPushButton() {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  async function run() {
    setBusy(true); setMsg('')
    try {
      const r = await testPush()
      setMsg(`✓ Sent via ${(r.delivered || []).join(', ') || 'none'}`)
    } catch (e: any) {
      const d = e?.response?.data?.detail
      setMsg(d ? String(d) : 'Failed')
    } finally {
      setBusy(false)
      setTimeout(() => setMsg(''), 6000)
    }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
      <button
        onClick={run}
        disabled={busy}
        style={{ padding: '5px 12px', borderRadius: 6, border: '0.5px solid var(--border-md, var(--border))', background: 'transparent', color: 'var(--text-secondary)', fontSize: 12, cursor: busy ? 'default' : 'pointer' }}
      >
        {busy ? 'Sending…' : 'Send test notification'}
      </button>
      {msg && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{msg}</span>}
    </div>
  )
}
