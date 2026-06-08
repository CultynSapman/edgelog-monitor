"""Finnhub adapter — news, insiders, earnings, IPO, quote, candles (fallback).

Free tier: 60 req/min, real-time US quotes. Base https://finnhub.io/api/v1.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://finnhub.io/api/v1"

# Finnhub insider transactionCode (SEC Form 4 codes) → direction
_BUY_CODES = {"P", "A", "M", "G"}
_SELL_CODES = {"S", "D", "F"}


def _iso(unix_seconds) -> str | None:
    if not unix_seconds:
        return None
    try:
        return datetime.fromtimestamp(int(unix_seconds), tz=timezone.utc).isoformat()
    except (ValueError, OSError, TypeError):
        return None


async def _news(key: str, symbol: str, **_) -> list | None:
    today = datetime.now(tz=timezone.utc).date()
    frm = today - timedelta(days=14)
    data = await get_json(f"{BASE}/company-news", params={
        "symbol": symbol.upper(), "from": frm.isoformat(), "to": today.isoformat(), "token": key,
    })
    if data is None or not isinstance(data, list):
        return None
    return [{
        "title": a.get("headline"),
        "url": a.get("url"),
        "time_published": _iso(a.get("datetime")),
        "summary": a.get("summary"),
        "sentiment_label": None,
        "sentiment_score": None,
        "source": a.get("source"),
    } for a in data[:50]]


async def _insiders(key: str, symbol: str, **_) -> list | None:
    data = await get_json(f"{BASE}/stock/insider-transactions", params={
        "symbol": symbol.upper(), "token": key,
    })
    if data is None or not isinstance(data, dict):
        return None
    out = []
    for t in data.get("data", [])[:50]:
        code = (t.get("transactionCode") or "").upper()
        ttype = "Buy" if code in _BUY_CODES else "Sell" if code in _SELL_CODES else code or "—"
        out.append({
            "date": t.get("transactionDate") or t.get("filingDate"),
            "name": t.get("name"),
            "title": "",
            "transaction_type": ttype,
            "shares": abs(t.get("change") or t.get("share") or 0),
            "price": t.get("transactionPrice"),
        })
    return out


async def _earnings(key: str, symbol: str, **_) -> list | None:
    data = await get_json(f"{BASE}/calendar/earnings", params={
        "symbol": symbol.upper(), "token": key,
    })
    if data is None or not isinstance(data, dict):
        return None
    out = []
    for e in data.get("earningsCalendar", []):
        act, est = e.get("epsActual"), e.get("epsEstimate")
        out.append({
            "date": e.get("date"),
            "eps_actual": act,
            "eps_estimate": est,
            "beat": (act is not None and est is not None and act >= est),
        })
    return out


async def _ipo(key: str, **_) -> list | None:
    today = datetime.now(tz=timezone.utc).date()
    to = today + timedelta(days=30)
    data = await get_json(f"{BASE}/calendar/ipo", params={
        "from": today.isoformat(), "to": to.isoformat(), "token": key,
    })
    if data is None or not isinstance(data, dict):
        return None
    return [{
        "symbol": i.get("symbol"),
        "name": i.get("name"),
        "ipo_date": i.get("date"),
        "exchange": i.get("exchange"),
        "price_range": i.get("price"),
        "shares": i.get("numberOfShares"),
    } for i in data.get("ipoCalendar", [])]


async def _quote(key: str, symbol: str, **_) -> dict | None:
    data = await get_json(f"{BASE}/quote", params={"symbol": symbol.upper(), "token": key})
    if data is None or not isinstance(data, dict) or not data.get("c"):
        return None
    return {
        "symbol": symbol.upper(),
        "price": data.get("c"),
        "change": data.get("d"),
        "change_pct": data.get("dp"),
        "high": data.get("h"),
        "low": data.get("l"),
        "open": data.get("o"),
        "prev_close": data.get("pc"),
        "timestamp": (data.get("t") or 0) * 1000,
    }


_HANDLERS = {
    "news": _news,
    "insiders": _insiders,
    "earnings": _earnings,
    "ipo": _ipo,
    "quote": _quote,
}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    key = await resolve_key("finnhub", db)
    if not key:
        return None
    return await handler(key, **kwargs)
