"""Benzinga adapter — options flow (unique), news/earnings fallback.

Commercial/optional: if the key is empty or the API returns 401/402, every handler
yields ``None`` so the router simply skips Benzinga.
"""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://api.benzinga.com/api"


async def _options_flow(key: str, symbol: str | None = None, **_) -> list | None:
    params = {"token": key, "pagesize": 50}
    if symbol:
        params["parameters[tickers]"] = symbol.upper()
    data = await get_json(f"{BASE}/v1/signal/option_activity", params=params,
                          headers={"accept": "application/json"})
    if data is None or not isinstance(data, dict):
        return None
    rows = data.get("option_activity") or data.get("signals")
    if not rows:
        return None
    return [{
        "symbol": r.get("ticker") or r.get("symbol"),
        "time": r.get("time") or r.get("date"),
        "type": r.get("put_call") or r.get("option_type"),
        "strike": r.get("strike_price"),
        "expiry": r.get("date_expiration"),
        "premium": r.get("cost_basis") or r.get("premium"),
        "size": r.get("size"),
        "sentiment": r.get("sentiment"),
    } for r in rows[:50]]


async def _news(key: str, symbol: str, **_) -> list | None:
    data = await get_json(f"{BASE}/v2/news", params={
        "token": key, "tickers": symbol.upper(), "pageSize": 30, "displayOutput": "full",
    }, headers={"accept": "application/json"})
    if data is None or not isinstance(data, list):
        return None
    return [{
        "title": a.get("title"),
        "url": a.get("url"),
        "time_published": a.get("created"),
        "summary": a.get("teaser"),
        "sentiment_label": None,
        "sentiment_score": None,
        "source": "Benzinga",
    } for a in data[:50]]


_HANDLERS = {"options_flow": _options_flow, "news": _news}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    key = await resolve_key("benzinga", db)
    if not key:
        return None
    return await handler(key, **kwargs)
