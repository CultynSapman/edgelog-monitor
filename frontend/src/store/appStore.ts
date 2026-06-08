import { create } from 'zustand'

type Theme = 'dark' | 'light' | 'system'

interface AppState {
  activePage: string
  setActivePage: (page: string) => void
  selectedTradeId: string | null
  setSelectedTradeId: (id: string | null) => void
  theme: Theme
  setTheme: (t: Theme) => void
  defaultContextDays: number
  setDefaultContextDays: (d: number) => void
  researchCacheSize: number
  setResearchCacheSize: (n: number) => void
}

export const useAppStore = create<AppState>((set) => ({
  activePage: 'dashboard',
  setActivePage: (page) => set({ activePage: page }),
  selectedTradeId: null,
  setSelectedTradeId: (id) => set({ selectedTradeId: id }),
  theme: (localStorage.getItem('theme') as Theme) || 'system',
  setTheme: (t) => set({ theme: t }),
  defaultContextDays: parseInt(localStorage.getItem('defaultContextDays') || '1', 10),
  setDefaultContextDays: (d) => {
    localStorage.setItem('defaultContextDays', String(d))
    set({ defaultContextDays: d })
  },
  researchCacheSize: parseInt(localStorage.getItem('researchCacheSize') || '100', 10),
  setResearchCacheSize: (n) => {
    localStorage.setItem('researchCacheSize', String(n))
    set({ researchCacheSize: n })
  },
}))
