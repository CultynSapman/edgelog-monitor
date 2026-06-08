"""AlphaVantage adapter — options chains (primary) + fallbacks.

Free tier: 25 req/day, 5/min. Base https://www.alphavantage.co/query.
Premium-gated responses carry an "Information"/"Note" key → treated as None so the
router falls through (and the reserved quota slot is released).
"""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://www.alphavantage.co/query"

# economic shorthand → AlphaVantage function
_ECON_FN = {
    "gdp": "REAL_GDP", "cpi": "CPI", "inflation": "INFLATION",
    "unemployment": "UNEMPLOYMENT", "nonfarm_payroll": "NONFARM_PAYROLL",
    "fedfunds": "FEDERAL_FUNDS_RATE", "10y_yield": "TREASURY_YIELD",
}


def _gated(data) -> bool:
    return isinstance(data, dict) and ("Information" in data or "Note" in data)


async def _options(key: str, symbol: str, **_) -> dict | None:
    data = await get_json(BASE, params={
        "function": "HISTORICAL_OPTIONS", "symbol": symbol.upper(), "apikey": key,
    })
    if data is None or _gated(data) or not isinstance(data, dict):
        return None
    rows = data.get("data")
    if not rows:
        return None
    calls, puts = [], []
    for r in rows:
        item = {
            "strike": r.get("strike"),
            "last": r.get("last"),
            "bid": r.get("bid"),
            "ask": r.get("ask"),
            "volume": r.get("volume"),
            "open_interest": r.get("open_interest"),
            "iv": r.get("implied_volatility"),
            "expiry": r.get("expiration"),
        }
        (calls if (r.get("type") == "call") else puts).append(item)
    cv = sum(int(c.get("volume") or 0) for c in calls)
    pv = sum(int(p.get("volume") or 0) for p in puts)
    return {
        "calls": calls,
        "puts": puts,
        "put_call_ratio": round(pv / cv, 2) if cv else None,
        "expiry_date": rows[0].get("expiration") if rows else None,
    }


async def _news(key: str, symbol: str, **_) -> list | None:
    data = await get_json(BASE, params={
        "function": "NEWS_SENTIMENT", "tickers": symbol.upper(), "apikey": key,
    })
    if data is None or _gated(data) or not isinstance(data, dict):
        return None
    feed = data.get("feed")
    if not feed:
        return None
    out = []
    for a in feed[:50]:
        ticker_score = next(
            (t.get("ticker_sentiment_score") for t in a.get("ticker_sentiment", [])
             if t.get("ticker") == symbol.upper()), None)
        out.append({
            "title": a.get("title"),
            "url": a.get("url"),
            "time_published": a.get("time_published"),
            "summary": a.get("summary"),
            "sentiment_label": a.get("overall_sentiment_label"),
            "sentiment_score": ticker_score or a.get("overall_sentiment_score"),
            "source": a.get("source"),
        })
    return out


async def _top_movers(key: str, **_) -> dict | None:
    data = await get_json(BASE, params={"function": "TOP_GAINERS_LOSERS", "apikey": key})
    if data is None or _gated(data) or not isinstance(data, dict):
        return None
    if "top_gainers" not in data:
        return None

    def norm(rows):
        return [{
            "symbol": r.get("ticker"),
            "price": r.get("price"),
            "change_pct": r.get("change_percentage"),
            "volume": r.get("volume"),
        } for r in (rows or [])[:25]]

    return {
        "gainers": norm(data.get("top_gainers")),
        "losers": norm(data.get("top_losers")),
        "most_active": norm(data.get("most_actively_traded")),
    }


async def _economic(key: str, indicator: str, **_) -> dict | None:
    fn = _ECON_FN.get(indicator.lower())
    if not fn:
        return None
    data = await get_json(BASE, params={"function": fn, "apikey": key})
    if data is None or _gated(data) or not isinstance(data, dict):
        return None
    rows = data.get("data")
    if not rows:
        return None
    points = []
    for r in reversed(rows[:24]):
        try:
            points.append({"date": r.get("date"), "value": float(r.get("value"))})
        except (TypeError, ValueError):
            continue
    return {"indicator": indicator.lower(), "unit": data.get("unit", ""), "data": points} if points else None


_HANDLERS = {
    "options": _options,
    "news": _news,
    "top_movers": _top_movers,
    "economic": _economic,
}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    key = await resolve_key("alphavantage", db)
    if not key:
        return None
    return await handler(key, **kwargs)
