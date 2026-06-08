import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getMonitorConfig, setMonitorConfig, testMonitorConfig } from '../../services/api'

const inputStyle: React.CSSProperties = {
  flex: 1, padding: '6px 8px', borderRadius: 4, border: '1px solid var(--border-md)',
  background: 'var(--bg-tertiary)', color: 'var(--text-primary)', outline: 'none', fontSize: 13,
}
const btnStyle: React.CSSProperties = {
  padding: '6px 14px', borderRadius: 4, border: '0.5px solid var(--border-md)',
  background: 'var(--bg-tertiary)', color: 'var(--text-primary)', fontSize: 12, cursor: 'pointer',
}

/** Computer-side: push generated alerts to an always-on self-hosted monitor server. */
export default function MonitorCard() {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['monitor-config'], queryFn: getMonitorConfig })
  const [enabled, setEnabled] = useState(false)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [test, setTest] = useState<{ ok?: boolean; detail?: string; busy?: boolean }>({})

  useEffect(() => { if (data) { setEnabled(data.enabled); setUrl(data.url || '') } }, [data])

  const save = useMutation({
    mutationFn: () => setMonitorConfig({ enabled, url: url.trim(), token: token.trim() || undefined }),
    onSuccess: () => {
      setToken('')
      qc.invalidateQueries({ queryKey: ['monitor-config'] })
      qc.invalidateQueries({ queryKey: ['alerts'] })   // list now reflects local vs. server
    },
  })

  async function runTest() {
    setTest({ busy: true })
    try { const r = await testMonitorConfig(); setTest({ ok: r.ok, detail: r.detail }) }
    catch (e: any) { setTest({ ok: false, detail: e?.response?.data?.detail || 'failed' }) }
  }

  return (
    <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: 14, fontWeight: 500 }}>Alerts Monitor Server</div>
      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6, margin: 0 }}>
        Push your alerts to an always-on self-hosted monitor so they keep firing when this computer is off.
        When enabled, the Alerts page and <strong>Generate alerts</strong> operate on the server. Phone pushes are sent by the server.
      </p>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
        <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
        Push alerts to monitor server
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 13, color: 'var(--text-secondary)', width: 56 }}>URL</span>
        <input style={inputStyle} placeholder="http://192.168.1.50:8000" value={url} onChange={e => setUrl(e.target.value)} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 13, color: 'var(--text-secondary)', width: 56 }}>Token</span>
        <input style={inputStyle} type="password" autoComplete="off"
               placeholder={data?.configured ? '•••• (unchanged)' : 'shared token'}
               value={token} onChange={e => setToken(e.target.value)} />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button onClick={() => save.mutate()} disabled={save.isPending} style={btnStyle}>
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
        <button onClick={runTest} disabled={test.busy} style={btnStyle}>
          {test.busy ? 'Testing…' : 'Test connection'}
        </button>
        {test.detail && (
          <span style={{ fontSize: 12, color: test.ok ? 'var(--green)' : '#dc2626' }}>
            {test.ok ? '✓ ' : '✗ '}{test.detail}
          </span>
        )}
      </div>
    </div>
  )
}
