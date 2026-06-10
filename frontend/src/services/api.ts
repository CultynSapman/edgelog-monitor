import axios from 'axios'
import { buildCacheKey, cacheGet, cacheSet } from '../utils/researchCache'
import { useAppStore } from '../store/appStore'

// Empty string (the server-bundled monitor UI) → relative/same-origin requests.
// undefined (local dev) → default to localhost.
const API_BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'

const api = axios.create({ baseURL: API_BASE, timeout: 30_000 })

// Longer timeout for AI endpoints — local LLMs can be slow on CPU
const aiApi = axios.create({ baseURL: API_BASE, timeout: 180_000 }) // 3 minutes

// The monitor's bundled UI authenticates to its own (token-guarded) backend with a token
// stored in localStorage. The local app leaves this unset (its backend needs no token).
function attachToken<T extends { headers: any }>(config: T): T {
  const t = localStorage.getItem('edgelog_alerts_token')
  if (t) config.headers.Authorization = `Bearer ${t}`
  return config
}
api.interceptors.request.use(attachToken)
aiApi.interceptors.request.use(attachToken)

// ── Self-hosted alerts monitor (push target) ──────────────────────────────────
export interface MonitorConfig { enabled: boolean; url: string; configured: boolean; token_masked: string }
export const getMonitorConfig = (): Promise<MonitorConfig> =>
  api.get('/api/settings/monitor').then(r => r.data)
export const setMonitorConfig = (data: { enabled?: boolean; url?: string; token?: string }): Promise<MonitorConfig & { status: string }> =>
  api.put('/api/settings/monitor', data).then(r => r.data)
export const testMonitorConfig = (): Promise<{ ok: boolean; detail: string }> =>
  api.post('/api/settings/monitor/test').then(r => r.data)

// ── Trades ────────────────────────────────────────────────────────────────────
export const getTrades = (params?: Record<string, unknown>) =>
  api.get('/api/trades/', { params }).then(r => r.data)

export const createTrade = (data: unknown) =>
  api.post('/api/trades/', data).then(r => r.data)

export const updateTrade = (id: string, data: unknown) =>
  api.patch(`/api/trades/${id}`, data).then(r => r.data)

export const deleteTrade = (id: string) =>
  api.delete(`/api/trades/${id}`)

export const importCSV = (file: File, broker = 'generic') => {
  const form = new FormData()
  form.append('file', file)
  return api.post(`/api/trades/import/csv?broker=${broker}`, form).then(r => r.data)
}

// ── Analytics ─────────────────────────────────────────────────────────────────
export const getSummary = (params?: Record<string, unknown>) =>
  api.get('/api/analytics/summary', { params }).then(r => r.data)

export const getPnlOverTime = (params?: Record<string, unknown>) =>
  api.get('/api/analytics/pnl-over-time', { params }).then(r => r.data)

export const getPnlByHour = () =>
  api.get('/api/analytics/by-hour').then(r => r.data)

export const getPnlByDay = () =>
  api.get('/api/analytics/by-day-of-week').then(r => r.data)

export const getPnlBySetup = () =>
  api.get('/api/analytics/by-setup').then(r => r.data)

export const getPnlByEmotion = () =>
  api.get('/api/analytics/by-emotion').then(r => r.data)

// ── AI Coach ──────────────────────────────────────────────────────────────────
export const askCoach = (question: string) =>
  aiApi.post('/api/ai/coach', { question }).then(r => r.data)

export const getInsights = () =>
  aiApi.get('/api/ai/insights').then(r => r.data)

// ── Replay ────────────────────────────────────────────────────────────────────
export const getReplayData = (tradeId: string, frequency = '1min', forceRefresh = false, cacheSubMinute = false) =>
  api.get(`/api/replay/${tradeId}`, { params: { frequency, force_refresh: forceRefresh, cache_sub_minute: cacheSubMinute } }).then(r => r.data)

export const getRaindropData = (tradeId: string, bucketSeconds = 30) =>
  api.get(`/api/replay/${tradeId}/raindrops`, { params: { bucket_seconds: bucketSeconds } }).then(r => r.data)

// ── Journal ───────────────────────────────────────────────────────────────────
export const updateJournal = (tradeId: string, data: unknown) =>
  api.patch(`/api/journal/${tradeId}`, data).then(r => r.data)

export const getJournalOptions = () =>
  api.get('/api/journal/options').then(r => r.data)

// ── Daily Notes ───────────────────────────────────────────────────────────────
export const getDailyNote = (date: string) =>
  api.get(`/api/daily-notes/${date}`).then(r => r.data)

export const upsertDailyNote = (date: string, data: unknown) =>
  api.put(`/api/daily-notes/${date}`, data).then(r => r.data)

export const listDailyNotes = (year: number, month: number) =>
  api.get('/api/daily-notes/', { params: { year, month } }).then(r => r.data)

export const getDailyNoteOptions = () =>
  api.get('/api/daily-notes/options').then(r => r.data)

// ── Screenshots ───────────────────────────────────────────────────────────────
export const uploadScreenshot = (tradeId: string, file: File) => {
  const form = new FormData()
  form.append('file', file)
  return api.post(`/api/screenshots/${tradeId}`, form).then(r => r.data)
}

export const deleteScreenshot = (tradeId: string, filename: string) =>
  api.delete(`/api/screenshots/${tradeId}/${filename}`).then(r => r.data)

export const screenshotUrl = (path: string) => {
  const [tradeId, filename] = path.split('/')
  return `${import.meta.env.VITE_API_URL || 'http://localhost:8000'}/api/screenshots/file/${tradeId}/${filename}`
}

// ── Chart Studies ─────────────────────────────────────────────────────────────
export const getStudies = (params?: Record<string, unknown>) =>
  api.get('/api/studies/', { params }).then(r => r.data)

export const createStudy = (data: unknown) =>
  api.post('/api/studies/', data).then(r => r.data)

export const updateStudy = (id: string, data: unknown) =>
  api.patch(`/api/studies/${id}`, data).then(r => r.data)

export const deleteStudy = (id: string) =>
  api.delete(`/api/studies/${id}`)

export const getStudyOptions = () =>
  api.get('/api/studies/options').then(r => r.data)

export const getStudyCandles = (studyId: string, frequency = '1min', forceRefresh = false, ctxDays = 1) =>
  api.get(`/api/studies/${studyId}/candles`, { params: { frequency, force_refresh: forceRefresh, ctx_days: ctxDays } }).then(r => r.data)

export const getStudyRaindropData = (studyId: string, bucketSeconds = 30) =>
  api.get(`/api/studies/${studyId}/raindrops`, { params: { bucket_seconds: bucketSeconds } }).then(r => r.data)

export const getCustomSetupTypes = () =>
  api.get('/api/studies/setup-types').then(r => r.data)

export const createCustomSetupType = (name: string) =>
  api.post('/api/studies/setup-types', { name }).then(r => r.data)

export const deleteCustomSetupType = (name: string) =>
  api.delete(`/api/studies/setup-types/${name}`).then(r => r.data)

export const uploadStudyScreenshot = (studyId: string, file: File) => {
  const form = new FormData()
  form.append('file', file)
  return api.post(`/api/studies/${studyId}/screenshots`, form).then(r => r.data)
}

export const deleteStudyScreenshot = (studyId: string, filename: string) =>
  api.delete(`/api/studies/${studyId}/screenshots/${filename}`).then(r => r.data)

export const studyScreenshotUrl = (path: string) => {
  const [studyId, filename] = path.split('/')
  return `${import.meta.env.VITE_API_URL || 'http://localhost:8000'}/api/studies/file/${studyId}/${filename}`
}

// ── Watchlist ─────────────────────────────────────────────────────────────────
export const getWatchlist = (date: string) =>
  api.get('/api/watchlist', { params: { date } }).then(r => r.data)

export const addWatchlistItem = (data: { target_date: string; symbol: string; setup_type?: string; notes?: string }) =>
  api.post('/api/watchlist', data).then(r => r.data)

export const updateWatchlistItem = (id: string, data: { setup_type?: string; notes?: string }) =>
  api.patch(`/api/watchlist/${id}`, data).then(r => r.data)

export const deleteWatchlistItem = (id: string) =>
  api.delete(`/api/watchlist/${id}`).then(r => r.data)

// Named watchlists (daily + static)
export interface WatchlistList {
  id: string; name: string; kind: 'daily' | 'static'; position: number; color: string | null; item_count: number
  live?: boolean   // keep this list's symbols streaming in the background (warm set)
}

// Background warm-set / live-recorder status (for the cap warning + indicator).
export interface LiveRecorderStatus {
  enabled: boolean; count: number; cap: number; truncated: boolean
  symbols: string[]; buffered_symbols: number; buffered_bars: number
}

export const getWatchlists = (): Promise<WatchlistList[]> =>
  api.get('/api/watchlist/lists').then(r => r.data)

export const createWatchlist = (name: string, color?: string) =>
  api.post('/api/watchlist/lists', { name, color }).then(r => r.data)

export const updateWatchlist = (id: string, data: { name?: string; position?: number; color?: string; live?: boolean }) =>
  api.patch(`/api/watchlist/lists/${id}`, data).then(r => r.data)

export const getLiveRecorderStatus = (): Promise<LiveRecorderStatus> =>
  api.get('/api/watchlist/live-status').then(r => r.data)

export const deleteWatchlist = (id: string) =>
  api.delete(`/api/watchlist/lists/${id}`).then(r => r.data)

export const getWatchlistItems = (listId: string) =>
  api.get(`/api/watchlist/lists/${listId}/items`).then(r => r.data)

export const addWatchlistItemToList = (listId: string, data: { symbol: string; setup_type?: string; notes?: string }) =>
  api.post(`/api/watchlist/lists/${listId}/items`, data).then(r => r.data)

export const importWatchlistXlsx = (file: File) => {
  const form = new FormData()
  form.append('file', file)
  return api.post('/api/watchlist/lists/import/xlsx', form).then(r => r.data) as Promise<{ created: { id: string; name: string; item_count: number }[] }>
}

// ── Research ──────────────────────────────────────────────────────────────────
export interface ScanFilters {
  symbol_contains?: string
  price_min?: number
  price_max?: number
  change_pct_min?: number
  change_pct_max?: number
  rel_volume_min?: number
  adr_pct_min?: number
  market_cap_tier?: string
  sector?: string
  exchange?: string
  ma_above?: number
  // ── Extended filters ──────────────────────────────────────────────────────
  volume_min?: number
  gap_pct_min?: number
  gap_pct_max?: number
  above_vwap?: boolean
  dcr_min?: number
  dcr_max?: number
  wcr_min?: number
  near_52w_high_pct?: number
  avg_dollar_vol_min?: number
  ma_below?: number
  universe?: string
  // ── Liquidity / premarket / catalyst filters ───────────────────────────────
  spread_pct_max?: number
  premarket_change_min?: number
  premarket_vol_min?: number
  float_min?: number
  float_max?: number
  has_news?: boolean
  days_to_cover_min?: number
}

export const runScan = (filters: ScanFilters) =>
  aiApi.get('/api/research/scan', { params: filters }).then(r => r.data)

export const runAiScan = (prompt: string) =>
  aiApi.post('/api/research/scan/ai', { prompt }).then(r => r.data)

export const runMovers = (direction: 'gainers' | 'losers', limit = 50) =>
  aiApi.get('/api/research/scan/movers', { params: { direction, limit } }).then(r => r.data)

// ── Saved scans (server-side, replaces localStorage presets) ──────────────────
export interface SavedScan { id: string; name: string; filters: ScanFilters; created_at: string | null }

export const listSavedScans = (): Promise<SavedScan[]> =>
  api.get('/api/research/saved-scans').then(r => r.data)

export const createSavedScan = (name: string, filters: ScanFilters): Promise<SavedScan> =>
  api.post('/api/research/saved-scans', { name, filters }).then(r => r.data)

export const deleteSavedScan = (id: string) =>
  api.delete(`/api/research/saved-scans/${id}`)

export async function getResearchCandles(
  symbol: string,
  frequency: string,
  from_date: string,
  to_date: string,
): Promise<unknown> {
  const key = buildCacheKey(symbol, frequency, from_date, to_date)
  const hit = cacheGet(key)
  if (hit !== null) return hit
  const data = await api
    .get(`/api/research/candles/${symbol}`, { params: { frequency, from_date, to_date } })
    .then(r => r.data)
  const maxSize = useAppStore.getState().researchCacheSize
  cacheSet(key, data, maxSize)
  return data
}

export const getResearchDrawings = (symbol: string) =>
  api.get(`/api/research/drawings/${symbol}`).then(r => r.data)

export const upsertResearchDrawing = (symbol: string, data: unknown) =>
  api.post(`/api/research/drawings/${symbol}`, data).then(r => r.data)

export const deleteResearchDrawing = (symbol: string, drawingId: string) =>
  api.delete(`/api/research/drawings/${symbol}/${drawingId}`).then(r => r.data)

export const getStockDetail = (symbol: string) =>
  api.get(`/api/research/stock/${symbol}`).then(r => r.data)

export const getResearchFinancials = (symbol: string) =>
  api.get(`/api/research/financials/${symbol}`).then(r => r.data)

export const getResearchEarnings = (symbol: string) =>
  api.get(`/api/research/earnings/${symbol}`).then(r => r.data)

export const getThemeTracker = () =>
  api.get('/api/research/theme-tracker').then(r => r.data)

export const getThemeHoldings = (symbol: string) =>
  api.get(`/api/research/theme-tracker/${symbol}/holdings`).then(r => r.data)

// ── Glossary ──────────────────────────────────────────────────────────────────
export interface GlossaryBlock { id: string; type: string; content: string; width?: 'full' | 'half' }

export const listGlossary = () =>
  api.get('/api/glossary').then(r => r.data)

export const getGlossaryEntry = (setupType: string) =>
  api.get(`/api/glossary/${encodeURIComponent(setupType)}`).then(r => r.data)

export const saveGlossaryEntry = (setupType: string, blocks: GlossaryBlock[]) =>
  api.put(`/api/glossary/${encodeURIComponent(setupType)}`, { blocks }).then(r => r.data)

export const deleteGlossaryEntry = (setupType: string) =>
  api.delete(`/api/glossary/${encodeURIComponent(setupType)}`).then(r => r.data)

// ── Settings: provider API keys ───────────────────────────────────────────────
export interface ProviderKeyInfo {
  provider: string
  label: string
  category: 'data' | 'notification'
  primary_label: string
  secondary_label: string
  hint: string
  source: 'db' | 'env' | 'unset'
  masked: string
  configured: boolean
  has_secondary: boolean
  secondary_masked: string
}

export const listApiKeys = (): Promise<{ providers: ProviderKeyInfo[] }> =>
  api.get('/api/settings/api-keys').then(r => r.data)

export const setApiKey = (provider: string, value: string, secondary = '') =>
  api.put(`/api/settings/api-keys/${provider}`, { value, secondary }).then(r => r.data)

export const clearApiKey = (provider: string) =>
  api.delete(`/api/settings/api-keys/${provider}`).then(r => r.data)

// ── Intelligence (multi-provider chimera) ─────────────────────────────────────
export const getNews = (symbol: string) =>
  api.get(`/api/intelligence/news/${symbol}`).then(r => r.data)

export const getInsiders = (symbol: string) =>
  api.get(`/api/intelligence/insiders/${symbol}`).then(r => r.data)

export const getInstitutional = (symbol: string) =>
  api.get(`/api/intelligence/institutional/${symbol}`).then(r => r.data)

export const getIntelOptions = (symbol: string) =>
  api.get(`/api/intelligence/options/${symbol}`).then(r => r.data)

export const getTranscript = (symbol: string) =>
  api.get(`/api/intelligence/transcripts/${symbol}`).then(r => r.data)

export const getEconomicSeries = (indicator: string) =>
  api.get(`/api/intelligence/economic/${indicator}`).then(r => r.data)

export const getTopMovers = () =>
  api.get('/api/intelligence/top-movers').then(r => r.data)

export const getIpoCalendar = () =>
  api.get('/api/intelligence/ipo-calendar').then(r => r.data)

export const getQuote = (symbol: string) =>
  api.get(`/api/intelligence/quote/${symbol}`).then(r => r.data)

export const getProviderQuota = () =>
  api.get('/api/intelligence/quota-status').then(r => r.data)

// ── Price Alerts ──────────────────────────────────────────────────────────────
export interface AlertStage {
  target_type: 'price' | 'indicator' | 'gap' | 'gapmove'
  operator: string
  threshold: number | null
  indicator: string | null
  period: number | null
  timeframe: string | null
  band_pct: number | null
  last_level: number | null
  gap_kind?: 'support' | 'resistance' | null
  gap_top?: number | null
  gap_bottom?: number | null
  direction?: 'up' | 'down' | null   // gapmove
  gap_pct?: number | null            // gapmove min %
  group?: number | null              // OR alerts: same group = ANDed branch
  label: string
}

export interface PriceAlert {
  id: string
  symbol: string
  operator: 'above' | 'below' | 'touch' | 'enter' | ''
  threshold: number | null
  target_type: 'price' | 'indicator' | 'compound' | 'gap' | 'gapmove'
  indicator: 'ema' | 'sma' | 'vwap' | null
  indicator_period: number | null
  indicator_timeframe: 'daily' | 'intraday' | null
  band_pct: number | null
  last_level: number | null
  // gapmove singles overload gap_kind with the direction ('up' | 'down')
  gap_kind?: 'support' | 'resistance' | 'up' | 'down' | null
  gap_top?: number | null
  gap_bottom?: number | null
  label: string
  combine: 'sequence' | 'and' | 'or' | null
  stages: AlertStage[] | null
  current_stage: number
  expires_at: string | null
  notify_steps: boolean
  reason: string | null
  source: string
  watchlist_id: string | null
  active: boolean
  triggered_at: string | null
  trigger_price: number | null
  created_at: string | null
}

export interface AlertCondition {
  target: 'price' | 'indicator' | 'gap' | 'gapmove'
  operator?: string
  threshold?: number
  indicator?: string
  period?: number
  timeframe?: string
  gap_kind?: 'support' | 'resistance'
  direction?: 'up' | 'down'      // gapmove: open vs prior close
  gap_pct?: number               // gapmove: min gap % (0/omitted = any)
  group?: number                 // OR alerts: same group = ANDed branch
}

export interface AlertCreatePayload {
  symbol: string
  target?: 'price' | 'indicator' | 'gap' | 'gapmove'
  operator?: string
  threshold?: number
  indicator?: string
  period?: number
  timeframe?: string
  band_pct?: number
  gap_kind?: 'support' | 'resistance'
  direction?: 'up' | 'down'
  gap_pct?: number
  reason?: string
  // Compound (manual multi-step). When set, `stages` is used and the single fields ignored.
  type?: 'sequence' | 'and' | 'or'
  stages?: AlertCondition[]
}

export const getAlerts = (): Promise<PriceAlert[]> =>
  api.get('/api/alerts').then(r => r.data)

// Ollama is slow → use the 180s aiApi instance
export const generateAlerts = (src: { watchlist_id?: string; date?: string }) =>
  aiApi.post('/api/alerts/generate', src).then(r => r.data)

export const createAlert = (data: AlertCreatePayload) =>
  api.post('/api/alerts', data).then(r => r.data)

export const updateAlert = (id: string, data: { operator?: string; threshold?: number; active?: boolean }) =>
  api.patch(`/api/alerts/${id}`, data).then(r => r.data)

export const deleteAlert = (id: string) =>
  api.delete(`/api/alerts/${id}`).then(r => r.data)

export const testPush = () =>
  api.post('/api/alerts/test-push').then(r => r.data)

export default api
