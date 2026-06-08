"""Twelve Data adapter — technical indicators, candles, quote.

Free tier: 800 req/day, 8/min. Base https://api.twelvedata.com.
"""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://api.twelvedata.com"

# our frequency strings → Twelve Data interval
_INTERVAL = {
    "1min": "1min", "5min": "5min", "15min": "15min", "30min": "30min",
    "1H": "1h", "4H": "4h", "daily": "1day", "weekly": "1week",
}


def _err(data) -> bool:
    return isinstance(data, dict) and data.get("status") == "error"


async def _candles(key: str, symbol: str, frequency: str = "1min", outputsize: int = 500, **_) -> list | None:
    interval = _INTERVAL.get(frequency, "1min")
    data = await get_json(f"{BASE}/time_series", params={
        "symbol": symbol.upper(), "interval": interval, "outputsize": outputsize, "apikey": key,
    })
    if data is None or _err(data):
        return None
    values = data.get("values") if isinstance(data, dict) else None
    if not values:
        return None
    out = []
    for v in reversed(values):  # Twelve Data returns newest-first
        try:
            out.append({
                "timestamp": v["datetime"],
                "open": float(v["open"]),
                "high": float(v["high"]),
                "low": float(v["low"]),
                "close": float(v["close"]),
                "volume": int(float(v.get("volume", 0) or 0)),
            })
        except (KeyError, ValueError):
            continue
    return out or None


async def _technical(key: str, symbol: str, indicator: str = "rsi",
                     interval: str = "1day", time_period: int = 14, **_) -> dict | None:
    data = await get_json(f"{BASE}/{indicator.lower()}", params={
        "symbol": symbol.upper(), "interval": interval, "time_period": time_period, "apikey": key,
    })
    if data is None or _err(data):
        return None
    values = data.get("values") if isinstance(data, dict) else None
    if not values:
        return None
    key_name = indicator.lower()
    points = []
    for v in reversed(values):
        raw = v.get(key_name) or v.get("value")
        if raw is None:
            # MACD/BBANDS return multiple fields; take the first numeric non-datetime
            raw = next((x for k, x in v.items() if k != "datetime"), None)
        try:
            points.append({"timestamp": v["datetime"], "value": float(raw)})
        except (TypeError, ValueError):
            continue
    return {"indicator": key_name, "period": time_period, "data": points} if points else None


async def _quote(key: str, symbol: str, **_) -> dict | None:
    data = await get_json(f"{BASE}/quote", params={"symbol": symbol.upper(), "apikey": key})
    if data is None or _err(data) or not isinstance(data, dict):
        return None
    close = data.get("close")
    if close is None:
        return None
    try:
        return {
            "symbol": symbol.upper(),
            "price": float(close),
            "change": float(data.get("change", 0) or 0),
            "change_pct": float(data.get("percent_change", 0) or 0),
            "high": float(data.get("high", 0) or 0),
            "low": float(data.get("low", 0) or 0),
            "open": float(data.get("open", 0) or 0),
            "prev_close": float(data.get("previous_close", 0) or 0),
            "timestamp": int(data.get("timestamp", 0) or 0) * 1000,
        }
    except (TypeError, ValueError):
        return None


_HANDLERS = {"candles": _candles, "technical": _technical, "quote": _quote}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    key = await resolve_key("twelve_data", db)
    if not key:
        return None
    return await handler(key, **kwargs)
