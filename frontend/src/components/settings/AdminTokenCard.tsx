import { useState } from 'react'

/** Monitor (server) UI: store the API token in localStorage so this browser can manage the
 *  token-guarded backend. Paste the same value set as ALERTS_API_TOKEN on the server. */
export default function AdminTokenCard() {
  const [token, setToken] = useState(localStorage.getItem('edgelog_alerts_token') || '')

  function save() {
    const t = token.trim()
    if (t) localStorage.setItem('edgelog_alerts_token', t)
    else localStorage.removeItem('edgelog_alerts_token')
    location.reload()   // re-fetch everything with the new token attached
  }

  return (
    <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: 14, fontWeight: 500 }}>Admin Token</div>
      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6, margin: 0 }}>
        This monitor's API is protected. Paste the same token you set as
        <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}> ALERTS_API_TOKEN</code> to manage alerts and keys here.
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input
          type="password" autoComplete="off" placeholder="API token" value={token}
          onChange={e => setToken(e.target.value)}
          style={{ flex: 1, padding: '6px 8px', borderRadius: 4, border: '1px solid var(--border-md)',
                   background: 'var(--bg-tertiary)', color: 'var(--text-primary)', outline: 'none', fontSize: 13 }}
        />
        <button onClick={save}
          style={{ padding: '6px 14px', borderRadius: 4, border: '0.5px solid var(--border-md)',
                   background: 'var(--bg-tertiary)', color: 'var(--text-primary)', fontSize: 12, cursor: 'pointer' }}>
          Save &amp; reload
        </button>
      </div>
    </div>
  )
}
