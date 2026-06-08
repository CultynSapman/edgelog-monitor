"""Polygon (Massive) adapter — paid backstop for all data types.

Reached only when free providers return None. Key = MASSIVE_API_KEY (provider
"polygon" in the registry). Base https://api.polygon.io.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://api.polygon.io"

_FREQ = {
    "1s": (1, "second"), "5s": (5, "second"), "15s": (15, "second"), "30s": (30, "second"),
    "1min": (1, "minute"), "5min": (5, "minute"), "15min": (15, "minute"),
    "30min": (30, "minute"), "1H": (1, "hour"), "4H": (4, "hour"),
    "daily": (1, "day"), "weekly": (1, "week"),
}


async def _candles(key: str, symbol: str, frequency: str = "daily",
                   start: str | None = None, end: str | None = None, **_) -> list | None:
    mult, span = _FREQ.get(frequency, (1, "day"))
    to = end or datetime.now(tz=timezone.utc).strftime("%Y-%m-%d")
    frm = start or (datetime.now(tz=timezone.utc) - timedelta(days=120)).strftime("%Y-%m-%d")
    data = await get_json(
        f"{BASE}/v2/aggs/ticker/{symbol.upper()}/range/{mult}/{span}/{frm}/{to}",
        params={"adjusted": "true", "sort": "asc", "limit": 50000, "apiKey": key},
    )
    if data is None or not isinstance(data, dict):
        return None
    results = data.get("results")
    if not results:
        return None
    return [{
        "timestamp": datetime.fromtimestamp(b["t"] / 1000, tz=timezone.utc).isoformat(),
        "open": b["o"], "high": b["h"], "low": b["l"], "close": b["c"],
        "volume": b["v"], "vwap": b.get("vw"),
    } for b in results]


async def _financials(key: str, symbol: str, **_) -> list | None:
    data = await get_json(f"{BASE}/vX/reference/financials", params={
        "ticker": symbol.upper(), "timeframe": "quarterly", "limit": 12,
        "sort": "period_of_report_date", "order": "desc", "apiKey": key,
    })
    if data is None or not isinstance(data, dict):
        return None
    rows = data.get("results")
    if not rows:
        return None
    out = []
    for r in rows[:8]:
        fins = r.get("financials", {})
        inc = fins.get("income_statement", {})
        eps = (inc.get("diluted_earnings_per_share") or {}).get("value")
        rev = (inc.get("revenues") or {}).get("value")
        out.append({
            "period": f'{r.get("fiscal_year", "")} {r.get("fiscal_period", "")}'.strip(),
            "label": r.get("fiscal_period"),
            "eps": eps,
            "revenue": rev,
            "eps_yoy": None,
            "rev_yoy": None,
        })
    return out


async def _earnings(key: str, symbol: str, **_) -> list | None:
    fins = await _financials(key, symbol)
    if not fins:
        return None
    return [{
        "date": f.get("period"),
        "eps_actual": f.get("eps"),
        "eps_estimate": None,
        "beat": None,
    } for f in fins]


async def _news(key: str, symbol: str, **_) -> list | None:
    data = await get_json(f"{BASE}/v2/reference/news", params={
        "ticker": symbol.upper(), "limit": 30, "order": "desc", "apiKey": key,
    })
    if data is None or not isinstance(data, dict):
        return None
    rows = data.get("results")
    if not rows:
        return None
    return [{
        "title": a.get("title"),
        "url": a.get("article_url"),
        "time_published": a.get("published_utc"),
        "summary": a.get("description"),
        "sentiment_label": None,
        "sentiment_score": None,
        "source": (a.get("publisher") or {}).get("name"),
    } for a in rows]


async def _top_movers(key: str, **_) -> dict | None:
    async def side(direction: str):
        data = await get_json(
            f"{BASE}/v2/snapshot/locale/us/markets/stocks/{direction}",
            params={"apiKey": key})
        if data is None or not isinstance(data, dict):
            return []
        return [{
            "symbol": t.get("ticker"),
            "price": (t.get("day") or {}).get("c") or (t.get("lastTrade") or {}).get("p"),
            "change_pct": t.get("todaysChangePerc"),
            "volume": (t.get("day") or {}).get("v"),
        } for t in (data.get("tickers") or [])[:25]]

    gainers = await side("gainers")
    losers = await side("losers")
    if not gainers and not losers:
        return None
    return {"gainers": gainers, "losers": losers, "most_active": []}


_HANDLERS = {
    "candles": _candles,
    "financials": _financials,
    "earnings": _earnings,
    "news": _news,
    "top_movers": _top_movers,
}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    key = await resolve_key("polygon", db)
    if not key:
        return None
    return await handler(key, **kwargs)
