"""Tradier adapter — real-time consolidated quote (brokerage account).

Bearer-token auth. Real-time for US stocks/options to account holders.
Base https://api.tradier.com/v1. (Streaming is handled separately in tradier_feed.)
"""
from __future__ import annotations

from datetime import datetime, timezone

from dateutil import tz
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://api.tradier.com/v1"

_ET = tz.gettz("America/New_York")

# Tradier timesales supports only these intraday intervals (no 30min/1H/4H).
_TIMESALES_INTERVAL = {"1min": "1min", "5min": "5min", "15min": "15min"}


def _to_et_param(iso: str | None) -> str | None:
    """Convert a UTC/ISO datetime string to Tradier's expected ET 'YYYY-MM-DD HH:MM'."""
    if not iso:
        return None
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(_ET).strftime("%Y-%m-%d %H:%M")


async def _quote(token: str, symbol: str, **_) -> dict | None:
    data = await get_json(f"{BASE}/markets/quotes", params={"symbols": symbol.upper()},
                          headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
    if data is None or not isinstance(data, dict):
        return None
    q = (data.get("quotes") or {}).get("quote")
    if isinstance(q, list):
        q = q[0] if q else None
    if not q or q.get("last") is None:
        return None
    return {
        "symbol": symbol.upper(),
        "price": q.get("last"),
        "change": q.get("change"),
        "change_pct": q.get("change_percentage"),
        "high": q.get("high"),
        "low": q.get("low"),
        "open": q.get("open"),
        "prev_close": q.get("prevclose"),
        "volume": q.get("volume"),
        "timestamp": q.get("trade_date"),
    }


async def _timesales(token: str, symbol: str, frequency: str = "1min",
                     start: str | None = None, end: str | None = None,
                     session_filter: str = "all", **_) -> list[dict] | None:
    """Real-time consolidated intraday bars with true volume + a per-bar ``vwap``.

    Returns ``[{timestamp(+00:00 UTC), open, high, low, close, volume, vwap}]`` or None
    when the interval isn't supported / no token. ``session_filter='all'`` includes
    pre/post-market. The authoritative source for the live gap-fill and session VWAP.
    """
    interval = _TIMESALES_INTERVAL.get(frequency)
    if interval is None:
        return None
    params = {"symbol": symbol.upper(), "interval": interval, "session_filter": session_filter}
    s, e = _to_et_param(start), _to_et_param(end)
    if s:
        params["start"] = s
    if e:
        params["end"] = e
    data = await get_json(f"{BASE}/markets/timesales", params=params,
                          headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
    if not isinstance(data, dict):
        return None
    series = data.get("series")
    bars = series.get("data") if isinstance(series, dict) else None
    if isinstance(bars, dict):     # a single bar comes back as an object, not a list
        bars = [bars]
    if not bars:
        return []
    out: list[dict] = []
    for b in bars:
        ts = b.get("timestamp")
        if ts is None:
            continue
        try:
            iso = datetime.fromtimestamp(int(ts), tz=timezone.utc).isoformat()
        except (ValueError, OSError, TypeError):
            continue
        out.append({
            "timestamp": iso,
            "open": b.get("open"), "high": b.get("high"),
            "low": b.get("low"), "close": b.get("close"),
            "volume": b.get("volume") or 0, "vwap": b.get("vwap"),
        })
    return out


_HANDLERS = {"quote": _quote, "timesales": _timesales}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    token = await resolve_key("tradier", db)
    if not token:
        return None
    return await handler(token, **kwargs)
