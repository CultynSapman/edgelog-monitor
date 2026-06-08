import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getStockDetail } from '../../services/api'
import NewsFeed from './NewsFeed'
import InsiderTable from './InsiderTable'
import InstitutionalTable from './InstitutionalTable'
import TranscriptViewer from './TranscriptViewer'
import OptionsChain from './OptionsChain'
import intel from './Intel.module.css'
import styles from './StockDetailPanel.module.css'

interface Props {
  symbol: string
}

type Tab = 'overview' | 'intel' | 'options'

function fmt(v: number | null | undefined, decimals = 2, prefix = '', suffix = ''): string {
  if (v == null) return '—'
  return `${prefix}${v.toFixed(decimals)}${suffix}`
}

function fmtMktCap(v: number | null | undefined): string {
  if (v == null) return '—'
  if (v >= 1e12) return '$' + (v / 1e12).toFixed(2) + 'T'
  if (v >= 1e9)  return '$' + (v / 1e9).toFixed(2) + 'B'
  if (v >= 1e6)  return '$' + (v / 1e6).toFixed(1) + 'M'
  return '$' + v.toLocaleString()
}

function fmtShares(v: number | null | undefined): string {
  if (v == null) return '—'
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B'
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M'
  if (v >= 1e3) return (v / 1e3).toFixed(0) + 'K'
  return String(v)
}

function fmtVol(v: number | null | undefined): string {
  if (v == null) return '—'
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + 'M'
  if (v >= 1_000) return (v / 1_000).toFixed(0) + 'K'
  return String(v)
}

function ChgSpan({ v }: { v: number | null | undefined }) {
  if (v == null) return <span>—</span>
  const cls = v >= 0 ? styles.green : styles.red
  return <span className={cls}>{v >= 0 ? '+' : ''}{v.toFixed(2)}%</span>
}

function weinLabel(stage: number | null | undefined): string {
  if (stage == null) return '—'
  return { 1: '1 – Basing', 2: '2 – Advancing', 3: '3 – Topping', 4: '4 – Declining' }[stage] ?? String(stage)
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={styles.section}>
      <div className={styles.sectionTitle}>{title}</div>
      {children}
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={styles.dataRow}>
      <span className={styles.label}>{label}</span>
      <span className={styles.value}>{children}</span>
    </div>
  )
}

function OverviewTab({ symbol }: Props) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['stock-detail', symbol],
    queryFn: () => getStockDetail(symbol),
    staleTime: 5 * 60 * 1000,
    enabled: !!symbol,
  })

  if (isLoading) return <div className={styles.loading}>Loading…</div>
  if (isError || !data) return <div className={styles.loading}>No data</div>

  return (
    <>
      <Section title="Company Info">
        <Row label="Market Cap">{fmtMktCap(data.market_cap)}</Row>
        <Row label="Shares Out">{fmtShares(data.shares_out)}</Row>
        <Row label="Sector">{data.sector || '—'}</Row>
        <Row label="Exchange">{data.exchange || '—'}</Row>
        {data.next_earnings_date && (
          <Row label="Next Earn~">{data.next_earnings_date}</Row>
        )}
      </Section>

      <Section title="Price & Volume">
        <Row label="Last">{fmt(data.price, 2, '$')}</Row>
        <Row label="Chg% Today"><ChgSpan v={data.change_pct_today} /></Row>
        <Row label="Chg% Yesterday"><ChgSpan v={data.chg_yesterday} /></Row>
        <Row label="Chg% Week"><ChgSpan v={data.chg_week} /></Row>
        <Row label="Volume">{fmtVol(data.volume)}</Row>
        <Row label="Avg Vol 50d">{fmtVol(data.avg_vol_50d)}</Row>
        <Row label="Avg $Vol 50d">{data.avg_dollar_vol_50d != null ? '$' + fmtVol(data.avg_dollar_vol_50d) : '—'}</Row>
        <Row label="52 Wk High">{fmt(data.hi_52w, 2, '$')}</Row>
        <Row label="52 Wk Low">{fmt(data.lo_52w, 2, '$')}</Row>
        <Row label="RV 20d">{data.rv_20d != null ? data.rv_20d.toFixed(2) + 'x' : '—'}</Row>
        <Row label="ADR% 20d">{fmt(data.adr_20d, 2, '', '%')}</Row>
        <Row label="U/D 20d">{data.ud_20 != null ? data.ud_20.toFixed(2) : '—'}</Row>
        <Row label="DCR">{data.dcr != null ? data.dcr + '%' : '—'}</Row>
        <Row label="WCR">{data.wcr != null ? data.wcr + '%' : '—'}</Row>
      </Section>

      <Section title="Momentum">
        <Row label="RS 1M"><ChgSpan v={data.rs_1m} /></Row>
        <Row label="RS 3M"><ChgSpan v={data.rs_3m} /></Row>
        <Row label="RS 12M"><ChgSpan v={data.rs_12m} /></Row>
        <Row label="Weinstein Stage">
          <span className={data.weinstein_stage === 2 ? styles.green : data.weinstein_stage === 4 ? styles.red : undefined}>
            {weinLabel(data.weinstein_stage)}
          </span>
        </Row>
      </Section>
    </>
  )
}

function IntelTab({ symbol }: Props) {
  return (
    <div>
      <div className={intel.sectionTitle}>News</div>
      <NewsFeed symbol={symbol} />
      <div className={intel.sectionTitle}>Insider Activity</div>
      <InsiderTable symbol={symbol} />
      <div className={intel.sectionTitle}>Institutional Holders</div>
      <InstitutionalTable symbol={symbol} />
      <div className={intel.sectionTitle}>Earnings Call</div>
      <TranscriptViewer symbol={symbol} />
    </div>
  )
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'intel', label: 'Intel' },
  { id: 'options', label: 'Options' },
]

export default function StockDetailPanel({ symbol }: Props) {
  const [tab, setTab] = useState<Tab>('overview')
  // Lightweight query (deduped with OverviewTab's) so the name shows in the header
  // across all tabs, not just Overview.
  const { data: detail } = useQuery({
    queryKey: ['stock-detail', symbol],
    queryFn: () => getStockDetail(symbol),
    staleTime: 5 * 60 * 1000,
    enabled: !!symbol,
  })

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <div className={styles.headerSymbol}>{symbol}</div>
        {detail?.name && <div className={styles.headerName}>{detail.name}</div>}
      </div>

      <div className={styles.tabBar}>
        {TABS.map(t => (
          <button
            key={t.id}
            className={`${styles.tabBtn} ${tab === t.id ? styles.tabActive : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className={styles.tabBody}>
        {/* Each tab mounts only when active → its queries fire lazily, conserving quota */}
        {tab === 'overview' && <OverviewTab symbol={symbol} />}
        {tab === 'intel' && <IntelTab symbol={symbol} />}
        {tab === 'options' && <OptionsChain symbol={symbol} />}
      </div>
    </div>
  )
}
