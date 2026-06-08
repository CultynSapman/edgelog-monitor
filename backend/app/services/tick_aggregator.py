"""
Aggregate raw tick data into OHLCV candles or raindrop bars.

Tick format (from data-service):
    { timestamp: int (ms), askPrice: float, bidPrice: float,
      askVolume: float, bidVolume: float }

Raindrop logic (per TrendSpider spec):
    - Split each time bucket into first half and second half by timestamp
    - first_half_vwap  = Σ(midprice × vol) / Σ(vol)  for first half
    - second_half_vwap = Σ(midprice × vol) / Σ(vol)  for second half
    - midprice = (askPrice + bidPrice) / 2
    - pressure: "buy"  if second > first  (price drifted up)
                "sell" if second < first  (price drifted down)
                "neutral" if equal
"""

from dataclasses import dataclass
from datetime import datetime, timezone


@dataclass
class Raindrop:
    timestamp: str          # ISO 8601, start of bucket
    high: float
    low: float
    first_half_vwap: float
    second_half_vwap: float
    volume: float
    pressure: str           # "buy" | "sell" | "neutral"


def _midprice(tick: dict) -> float:
    return (tick["askPrice"] + tick["bidPrice"]) / 2


def _total_vol(tick: dict) -> float:
    return (tick.get("askVolume") or 0) + (tick.get("bidVolume") or 0)


def _vwap(ticks: list[dict]) -> float | None:
    if not ticks:
        return None
    total_vol = sum(_total_vol(t) for t in ticks)
    if total_vol == 0:
        # Fall back to simple average when volume data is absent
        return sum(_midprice(t) for t in ticks) / len(ticks)
    return sum(_midprice(t) * _total_vol(t) for t in ticks) / total_vol


def _bucket_ticks(ticks: list[dict], bucket_ms: int) -> dict[int, list[dict]]:
    """Group ticks into time buckets. Returns {bucket_start_ms: [ticks]}."""
    buckets: dict[int, list[dict]] = {}
    for tick in ticks:
        start = (tick["timestamp"] // bucket_ms) * bucket_ms
        buckets.setdefault(start, []).append(tick)
    return buckets


def aggregate_raindrops(ticks: list[dict], bucket_seconds: int = 30) -> list[Raindrop]:
    """Convert raw ticks to raindrop bars."""
    if not ticks:
        return []

    bucket_ms = bucket_seconds * 1000
    buckets = _bucket_ticks(ticks, bucket_ms)
    result: list[Raindrop] = []

    for start_ms in sorted(buckets):
        bucket = buckets[start_ms]
        mid_ms = start_ms + bucket_ms // 2

        first_half  = [t for t in bucket if t["timestamp"] <  mid_ms]
        second_half = [t for t in bucket if t["timestamp"] >= mid_ms]

        fv = _vwap(first_half)  or _vwap(bucket)
        sv = _vwap(second_half) or _vwap(bucket)
        if fv is None or sv is None:
            continue

        midprices = [_midprice(t) for t in bucket]
        volume    = sum(_total_vol(t) for t in bucket)

        if sv > fv:
            pressure = "buy"
        elif sv < fv:
            pressure = "sell"
        else:
            pressure = "neutral"

        ts = datetime.fromtimestamp(start_ms / 1000, tz=timezone.utc).isoformat()
        result.append(Raindrop(
            timestamp=ts,
            high=round(max(midprices), 6),
            low=round(min(midprices), 6),
            first_half_vwap=round(fv, 6),
            second_half_vwap=round(sv, 6),
            volume=round(volume, 4),
            pressure=pressure,
        ))

    return result


def aggregate_candles_from_ticks(ticks: list[dict], bucket_seconds: int) -> list[dict]:
    """Convert raw ticks to OHLCV candles (for sub-minute frequencies)."""
    if not ticks:
        return []

    bucket_ms = bucket_seconds * 1000
    buckets = _bucket_ticks(ticks, bucket_ms)
    result: list[dict] = []

    for start_ms in sorted(buckets):
        bucket = buckets[start_ms]
        midprices = [_midprice(t) for t in bucket]
        volume    = sum(_total_vol(t) for t in bucket)

        ts = datetime.fromtimestamp(start_ms / 1000, tz=timezone.utc).isoformat()
        result.append({
            "timestamp": ts,
            "open":   round(midprices[0],       6),
            "high":   round(max(midprices),      6),
            "low":    round(min(midprices),      6),
            "close":  round(midprices[-1],       6),
            "volume": round(volume,              4),
        })

    return result
