"""Intelligence API — single-symbol research data via the provider router.

Every endpoint runs through ``provider_router.get`` (free providers first, paid
Polygon last) behind a small in-process TTL cache. When the whole chain is
exhausted/unavailable the response degrades gracefully to
``{"data": <empty>, "provider": null, "unavailable": true}`` (HTTP 200) so the UI
can show a tasteful placeholder rather than an error.
"""
from __future__ import annotations

import time

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.services import provider_router

router = APIRouter()

# ── TTL cache (seconds) ───────────────────────────────────────────────────────
_TTL = {
    "news": 14_400, "insiders": 172_800, "institutional": 604_800,
    "financials": 86_400, "earnings": 86_400, "transcripts": 2_592_000,
    "options": 1_800, "options_flow": 300, "economic": 86_400,
    "ipo": 86_400, "top_movers": 600, "quote": 10,
}

_cache: dict[str, tuple[float, dict]] = {}


def _cache_get(key: str, ttl: float):
    hit = _cache.get(key)
    if hit and (time.time() - hit[0]) < ttl:
        return hit[1]
    return None


def _cache_set(key: str, value: dict) -> None:
    _cache[key] = (time.time(), value)


async def _serve(data_type: str, cache_key: str, db: AsyncSession, *, default, **kwargs) -> dict:
    full_key = f"{data_type}:{cache_key}"
    ttl = _TTL.get(data_type, 600)
    cached = _cache_get(full_key, ttl)
    if cached is not None:
        return cached
    try:
        res = await provider_router.get(data_type, db=db, **kwargs)
    except HTTPException as exc:
        if exc.status_code == 503:
            return {"data": default, "provider": None, "unavailable": True}
        raise
    payload = {"data": res["data"], "provider": res["provider"], "unavailable": False}
    _cache_set(full_key, payload)  # cache only successful responses
    return payload


# ── Single-symbol endpoints ───────────────────────────────────────────────────
@router.get("/news/{symbol}")
async def news(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("news", symbol.upper(), db, default=[], symbol=symbol)


@router.get("/insiders/{symbol}")
async def insiders(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("insiders", symbol.upper(), db, default=[], symbol=symbol)


@router.get("/institutional/{symbol}")
async def institutional(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("institutional", symbol.upper(), db, default=[], symbol=symbol)


@router.get("/financials/{symbol}")
async def financials(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("financials", symbol.upper(), db, default=[], symbol=symbol)


@router.get("/earnings/{symbol}")
async def earnings(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("earnings", symbol.upper(), db, default=[], symbol=symbol)


@router.get("/transcripts/{symbol}")
async def transcripts(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("transcripts", symbol.upper(), db, default=None, symbol=symbol)


@router.get("/options/{symbol}")
async def options(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("options", symbol.upper(), db, default=None, symbol=symbol)


@router.get("/options-flow/{symbol}")
async def options_flow(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("options_flow", symbol.upper(), db, default=[], symbol=symbol)


@router.get("/quote/{symbol}")
async def quote(symbol: str, db: AsyncSession = Depends(get_db)):
    return await _serve("quote", symbol.upper(), db, default=None, symbol=symbol)


# ── Macro / market-wide endpoints ─────────────────────────────────────────────
@router.get("/economic/{indicator}")
async def economic(indicator: str, db: AsyncSession = Depends(get_db)):
    return await _serve("economic", indicator.lower(), db, default=None, indicator=indicator)


@router.get("/ipo-calendar")
async def ipo_calendar(db: AsyncSession = Depends(get_db)):
    return await _serve("ipo", "_", db, default=[])


@router.get("/top-movers")
async def top_movers(db: AsyncSession = Depends(get_db)):
    return await _serve("top_movers", "_", db, default={"gainers": [], "losers": [], "most_active": []})


# ── Diagnostics ───────────────────────────────────────────────────────────────
@router.get("/quota-status")
async def quota_status():
    return provider_router.quota_status()
