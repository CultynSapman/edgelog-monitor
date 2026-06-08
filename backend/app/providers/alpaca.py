"""Alpaca adapter — real-time IEX candles (gap-fill) + quote.

Free tier: real-time IEX, no 15-min delay. Base https://data.alpaca.markets/v2.
Used by the candle assembler to fill Polygon's T-15min → T-now gap.
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key, resolve_secondary
from app.providers._http import get_json

BASE = "https://data.alpaca.markets/v2"

# our frequency strings → Alpaca timeframe
_TIMEFRAME = {
    "1min": "1Min", "5min": "5Min", "15min": "15Min", "30min": "30Min",
    "1H": "1Hour", "4H": "4Hour", "daily": "1Day", "weekly": "1Week",
}


async def _candles(headers: dict, symbol: str, frequency: str = "1min",
                   start: str | None = None, end: str | None = None, limit: int = 10000, **_) -> list | None:
    tf = _TIMEFRAME.get(frequency, "1Min")
    params = {"timeframe": tf, "feed": "iex", "limit": limit, "adjustment": "raw"}
    if start:
        params["start"] = start
    if end:
        params["end"] = end
    data = await get_json(f"{BASE}/stocks/{symbol.upper()}/bars", params=params, headers=headers)
    if data is None or not isinstance(data, dict):
        return None
    bars = data.get("bars")
    if not bars:
        return None
    out = []
    for b in bars:
        try:
            out.append({
                "timestamp": b["t"],               # RFC-3339 string from Alpaca
                "open": b["o"], "high": b["h"], "low": b["l"], "close": b["c"],
                "volume": int(b.get("v", 0)),
            })
        except KeyError:
            continue
    return out or None


async def _quote(headers: dict, symbol: str, **_) -> dict | None:
    data = await get_json(f"{BASE}/stocks/{symbol.upper()}/trades/latest",
                          params={"feed": "iex"}, headers=headers)
    if data is None or not isinstance(data, dict):
        return None
    trade = data.get("trade")
    if not trade or trade.get("p") is None:
        return None
    ts = trade.get("t")
    return {
        "symbol": symbol.upper(),
        "price": trade.get("p"),
        "volume": trade.get("s"),
        "timestamp": ts,
    }


_HANDLERS = {"candles": _candles, "quote": _quote}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    key = await resolve_key("alpaca", db)
    secret = await resolve_secondary("alpaca", db)
    if not key or not secret:
        return None
    headers = {"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret}
    return await handler(headers, **kwargs)
