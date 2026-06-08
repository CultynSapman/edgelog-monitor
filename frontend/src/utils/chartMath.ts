import { Time, LineData } from 'lightweight-charts'

export type MinimalCandle = {
  timestamp: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export function toTime(ts: string): Time {
  const d = new Date(ts)
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  const p = Object.fromEntries(formatter.formatToParts(d).map(p => [p.type, p.value]))
  const utcStr = `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}:${p.second}Z`
  return (new Date(utcStr).getTime() / 1000) as Time
}

export function calcSMA(candles: MinimalCandle[], period: number): LineData[] {
  return candles.slice(period - 1).map((_, i) => {
    const slice = candles.slice(i, i + period)
    return { 
      time: toTime(candles[i + period - 1].timestamp), 
      value: slice.reduce((s, c) => s + c.close, 0) / period 
    }
  })
}

// Extract the ET date string (YYYY-MM-DD) for session boundary detection
function etDate(ts: string): string {
  const d = new Date(ts)
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit',
  })
  const p = Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]))
  return `${p.year}-${p.month}-${p.day}`
}

export function calcVWAP(candles: MinimalCandle[]): LineData[] {
  let cumPV = 0, cumVol = 0, lastDate = ''
  return candles.map(c => {
    const date = etDate(c.timestamp)
    // Reset accumulator at start of each new session
    if (date !== lastDate) {
      cumPV = 0
      cumVol = 0
      lastDate = date
    }
    const typical = (c.high + c.low + c.close) / 3
    cumPV += typical * c.volume
    cumVol += c.volume
    return {
      time: toTime(c.timestamp),
      value: cumVol > 0 ? cumPV / cumVol : typical,
    }
  })
}

export function calcRSI(candles: MinimalCandle[], period = 14): LineData[] {
  if (candles.length < period + 1) return []
  const results: LineData[] = []
  let avgGain = 0, avgLoss = 0
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close
    if (diff > 0) avgGain += diff
    else avgLoss -= diff
  }
  avgGain /= period
  avgLoss /= period
  for (let i = period; i < candles.length; i++) {
    if (i > period) {
      const diff = candles[i].close - candles[i - 1].close
      avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period
      avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period
    }
    const rs = avgLoss === 0 ? Infinity : avgGain / avgLoss
    results.push({ time: toTime(candles[i].timestamp), value: 100 - 100 / (1 + rs) })
  }
  return results
}

export function calcBollinger(candles: MinimalCandle[], period = 20, mult = 2) {
  const upper: LineData[] = [], mid: LineData[] = [], lower: LineData[] = []
  for (let i = period - 1; i < candles.length; i++) {
    const sl = candles.slice(i - period + 1, i + 1)
    const avg = sl.reduce((s, c) => s + c.close, 0) / period
    const std = Math.sqrt(sl.reduce((s, c) => s + Math.pow(c.close - avg, 2), 0) / period)
    const t = toTime(candles[i].timestamp)
    upper.push({ time: t, value: avg + mult * std })
    mid.push({ time: t, value: avg })
    lower.push({ time: t, value: avg - mult * std })
  }
  return { upper, mid, lower }
}
export function calcEMA(candles: MinimalCandle[], period: number): LineData[] {
  if (candles.length < period) return []
  const k = 2 / (period + 1)
  const results: LineData[] = []
  
  // Calculate initial SMA for the first EMA point
  let sum = 0
  for (let i = 0; i < period; i++) sum += candles[i].close
  let currentEma = sum / period
  const t0 = toTime(candles[period - 1].timestamp)
  results.push({ time: t0, value: currentEma })
  
  // EMA multiplier
  for (let i = period; i < candles.length; i++) {
    currentEma = (candles[i].close - currentEma) * k + currentEma
    results.push({ time: toTime(candles[i].timestamp), value: currentEma })
  }
  return results
}

export type MACDResult = {
  macd: LineData[]
  signal: LineData[]
  histogram: LineData[] // Actually we construct the histogram out of the difference
}

export function calcMACD(candles: MinimalCandle[], fast = 12, slow = 26, signal = 9): MACDResult {
  const fastEma = calcEMA(candles, fast)
  const slowEma = calcEMA(candles, slow)
  
  const macdData: LineData[] = []
  
  // Align fast and slow EMAs to calculate MACD line
  let slowIdx = 0
  let fastIdx = 0
  
  // Find matching start
  while(fastIdx < fastEma.length && slowIdx < slowEma.length) {
    if (fastEma[fastIdx].time === slowEma[slowIdx].time) {
      macdData.push({
        time: fastEma[fastIdx].time,
        value: fastEma[fastIdx].value - slowEma[slowIdx].value
      })
      fastIdx++; slowIdx++;
    } else if (fastEma[fastIdx].time < slowEma[slowIdx].time) {
      fastIdx++
    } else {
      slowIdx++
    }
  }
  
  // Calculate Signal Line (EMA of MACD line)
  // We mock candles to pass into calcEMA, this is a bit hacky. Let's just do EMA math inline.
  const signalData: LineData[] = []
  const histogramData: LineData[] = []
  
  if (macdData.length >= signal) {
    const k = 2 / (signal + 1)
    let sum = 0
    for(let i=0; i<signal; i++) sum += macdData[i].value
    let currentSignal = sum / signal
    
    signalData.push({ time: macdData[signal-1].time, value: currentSignal })
    histogramData.push({ time: macdData[signal-1].time, value: macdData[signal-1].value - currentSignal })
    
    for (let i = signal; i < macdData.length; i++) {
      currentSignal = (macdData[i].value - currentSignal) * k + currentSignal
      signalData.push({ time: macdData[i].time, value: currentSignal })
      histogramData.push({ time: macdData[i].time, value: macdData[i].value - currentSignal })
    }
  }

  return { macd: macdData, signal: signalData, histogram: histogramData }
}
