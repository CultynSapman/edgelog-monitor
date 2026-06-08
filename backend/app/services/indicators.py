"""Server-side indicator levels for dynamic price alerts (EMA / SMA / session VWAP).

Mirrors the frontend formulas in utils/chartMath.ts. The evaluator calls
``current_level`` each poll; results are TTL-cached so we don't refetch candles every
60s per symbol (a daily 20-EMA barely moves within 10 minutes).
"""
from __future__ import annotations

import logging
import time as _time
from datetime import datetime, timedelta, timezone

from dateutil import tz
from sqlalchemy.ext.asyncio import AsyncSession

from app.providers import tradier
from app.services import provider_router

logger = logging.getLogger(__name__)

_ET = tz.gettz("America/New_York")

# (symbol, indicator, period, timeframe) → (monotonic_ts, level)
_cache: dict[tuple, tuple[float, float]] = {}
_TTL_DAILY = 600.0
_TTL_INTRADAY = 120.0


# ── math (mirrors chartMath.ts) ───────────────────────────────────────────────
def sma(closes: list[float], period: int) -> float | None:
    if not period or len(closes) < period:
        return None
    return sum(closes[-period:]) / period


def ema(closes: list[float], period: int) -> float | None:
    if not period or len(closes) < period:
        return None
    k = 2 / (period + 1)
    cur = sum(closes[:period]) / period           # SMA seed
    for c in closes[period:]:
        cur = c * k + cur * (1 - k)
    return cur


def _et_date(ts: str) -> str:
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(_ET).strftime("%Y-%m-%d")
    except (ValueError, AttributeError):
        return (ts or "")[:10]


def session_vwap(candles: list[dict]) -> float | None:
    """Cumulative VWAP of the most recent session (resets at each ET date boundary)."""
    cum_pv = cum_vol = 0.0
    last_date = None
    val: float | None = None
    for c in candles:
        d = _et_date(c.get("timestamp", ""))
        if d != last_date:
            cum_pv = cum_vol = 0.0
            last_date = d
        try:
            typical = (c["high"] + c["low"] + c["close"]) / 3
        except (KeyError, TypeError):
            continue
        vol = c.get("volume") or 0
        cum_pv += typical * vol
        cum_vol += vol
        val = cum_pv / cum_vol if cum_vol > 0 else typical
    return val


async def _vwap_realtime(symbol: str, db: AsyncSession) -> float | None:
    """Authoritative session VWAP from Tradier's real-time consolidated 1-min bars.

    Uses each bar's own ``vwap`` weighted by true volume — accurate and real-time (no
    15-min delay), incl. pre/post-market. Returns None when Tradier isn't entitled so the
    caller can fall back to the (delayed) provider candles.
    """
    start = datetime.now(_ET).replace(hour=0, minute=0, second=0, microsecond=0) \
        .astimezone(timezone.utc).isoformat()
    try:
        bars = await tradier.fetch("timesales", db=db, symbol=symbol.upper(),
                                   frequency="1min", start=start)
    except Exception as exc:  # noqa: BLE001
        logger.info("indicators: tradier vwap fetch failed for %s: %s", symbol, exc)
        return None
    if not bars:
        return None
    cum_pv = cum_vol = 0.0
    for b in bars:
        vol = b.get("volume") or 0
        wp = b.get("vwap")
        if wp is None:
            try:
                wp = (b["high"] + b["low"] + b["close"]) / 3
            except (KeyError, TypeError):
                continue
        cum_pv += wp * vol
        cum_vol += vol
    return cum_pv / cum_vol if cum_vol > 0 else None


# ── candle fetch + level ──────────────────────────────────────────────────────
async def _fetch_candles(symbol: str, indicator: str, period: int | None,
                         timeframe: str, db: AsyncSession) -> list[dict]:
    today = datetime.now(timezone.utc).date()
    if indicator == "vwap":
        freq, start = "5min", today - timedelta(days=4)      # last ~2 sessions; VWAP uses the latest
    elif timeframe == "daily":
        freq, start = "daily", today - timedelta(days=max((period or 20) * 5, 90))
    else:
        freq, start = "5min", today - timedelta(days=5)
    try:
        res = await provider_router.get(
            "candles", db=db, symbol=symbol.upper(),
            frequency=freq, start=start.isoformat(), end=today.isoformat(),
        )
        return res.get("data") or []
    except Exception as exc:  # noqa: BLE001
        logger.info("indicators: candle fetch failed for %s: %s", symbol, exc)
        return []


async def current_level(symbol: str, indicator: str, period: int | None,
                        timeframe: str, db: AsyncSession) -> float | None:
    key = (symbol.upper(), indicator, period, timeframe)
    ttl = _TTL_DAILY if timeframe == "daily" else _TTL_INTRADAY
    now = _time.monotonic()
    hit = _cache.get(key)
    if hit and (now - hit[0]) < ttl:
        return hit[1]

    if indicator == "vwap":
        # Prefer Tradier real-time consolidated VWAP; fall back to (delayed) provider candles.
        level = await _vwap_realtime(symbol, db)
        if level is None:
            candles = await _fetch_candles(symbol, indicator, period, timeframe, db)
            level = session_vwap(candles) if candles else None
    else:
        candles = await _fetch_candles(symbol, indicator, period, timeframe, db)
        if not candles:
            return None
        closes = [c["close"] for c in candles if c.get("close") is not None]
        level = ema(closes, period) if indicator == "ema" else sma(closes, period) if indicator == "sma" else None

    if level is not None:
        _cache[key] = (now, level)
    return level
