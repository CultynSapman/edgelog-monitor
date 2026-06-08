import logging
from datetime import datetime, timedelta
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.models.candle import CandleCache
from app.models.trade import Trade
from app.services.tick_aggregator import aggregate_raindrops

logger = logging.getLogger(__name__)
router = APIRouter()

REPLAY_PRE_MINUTES  = 30
REPLAY_POST_MINUTES = 30

TICK_FREQUENCIES    = {"5sec", "10sec", "30sec"}
SUB_MINUTE_FREQS    = {"1sec", "5sec", "10sec", "30sec"}  # never auto-cached


# ── Helpers ───────────────────────────────────────────────────────────────────

def _resolve_symbol(trade: Trade) -> str:
    symbol = trade.underlying_symbol or trade.symbol
    return symbol.split()[0].upper()


async def _fetch_candles_from_data_service(
    symbol: str, start_dt: datetime, end_dt: datetime, frequency: str
) -> tuple[list[dict], str]:
    """Call the data microservice /candles endpoint. Returns (candles, source)."""
    url = f"{settings.DATA_SERVICE_URL}/candles"
    params = {
        "symbol":    symbol,
        "start":     start_dt.isoformat(),
        "end":       end_dt.isoformat(),
        "frequency": frequency,
    }
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.get(url, params=params)
        if resp.status_code == 200:
            body = resp.json()
            return body.get("candles", []), body.get("source", "data_service")
        logger.warning("Data service candles %s: HTTP %s", symbol, resp.status_code)
    except Exception as exc:
        logger.warning("Data service unreachable (candles): %s", exc)
    return [], ""


async def _fetch_ticks_from_data_service(
    symbol: str, start_dt: datetime, end_dt: datetime
) -> list[dict]:
    """Call the data microservice /ticks endpoint. Returns [] on any failure."""
    url = f"{settings.DATA_SERVICE_URL}/ticks"
    params = {
        "symbol": symbol,
        "start":  start_dt.isoformat(),
        "end":    end_dt.isoformat(),
    }
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.get(url, params=params)
        if resp.status_code == 200:
            return resp.json().get("ticks", [])
        logger.warning("Data service ticks %s: HTTP %s", symbol, resp.status_code)
    except Exception as exc:
        logger.warning("Data service unreachable (ticks): %s", exc)
    return []


# ── Candle replay ─────────────────────────────────────────────────────────────

@router.get("/{trade_id}")
async def get_replay_data(
    trade_id: UUID,
    frequency: str = Query(
        "1min",
        regex="^(1sec|5sec|10sec|30sec|1min|5min|15min|daily)$",
    ),
    force_refresh: bool = Query(False),
    cache_sub_minute: bool = Query(
        False,
        description="Persist sub-minute candles to the DB cache. Off by default — "
                    "tick-derived data can be large and is cheap to re-fetch.",
    ),
    db: AsyncSession = Depends(get_db),
):
    """
    Fetch OHLCV candle data for a trade's replay window.

    Data source priority:
      1. PostgreSQL candle cache (skipped for sub-minute freqs unless cache_sub_minute=True,
         or when force_refresh=True)
      2. Data microservice (Polygon tier 1→2→3 fallback)
    """
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")
    if not trade.entry_time:
        raise HTTPException(status_code=400, detail="Trade has no entry time")

    symbol   = _resolve_symbol(trade)
    start_dt = trade.entry_time - timedelta(minutes=REPLAY_PRE_MINUTES)
    end_dt   = (trade.exit_time or trade.entry_time) + timedelta(minutes=REPLAY_POST_MINUTES)

    is_sub_minute = frequency in SUB_MINUTE_FREQS

    # ── 1. Check cache ────────────────────────────────────────────────────────
    # Sub-minute data is never read from cache unless the user explicitly chose
    # to cache it (cache_sub_minute=True stores it; it will be served from
    # cache on subsequent requests).
    if not force_refresh:
        cached = await db.execute(
            select(CandleCache)
            .where(
                CandleCache.symbol    == symbol,
                CandleCache.frequency == frequency,
                CandleCache.timestamp >= start_dt,
                CandleCache.timestamp <= end_dt,
            )
            .order_by(CandleCache.timestamp)
        )
        candles = cached.scalars().all()
        if candles:
            return _candle_response(trade_id, symbol, frequency, trade, candles, source="cache")

    # ── 2. Data microservice ──────────────────────────────────────────────────
    raw_candles, ds_source = await _fetch_candles_from_data_service(symbol, start_dt, end_dt, frequency)

    # ── 3. No data ────────────────────────────────────────────────────────────
    if not raw_candles:
        raise HTTPException(
            status_code=502,
            detail=f"No candle data available for {symbol} at {frequency}."
        )

    # ── 4. Persist to cache ───────────────────────────────────────────────────
    # Sub-minute candles are only cached when the user explicitly requests it
    # (cache_sub_minute=True). Minute+ candles are always cached.
    should_cache = raw_candles and (not is_sub_minute or cache_sub_minute)
    if should_cache:
        await db.execute(
            delete(CandleCache).where(
                CandleCache.symbol    == symbol,
                CandleCache.frequency == frequency,
                CandleCache.timestamp >= start_dt,
                CandleCache.timestamp <= end_dt,
            )
        )
        for c in raw_candles:
            db.add(CandleCache(
                symbol=symbol, frequency=frequency,
                timestamp=datetime.fromisoformat(c["timestamp"]),
                open=c["open"], high=c["high"], low=c["low"],
                close=c["close"], volume=c["volume"],
            ))
        trade.candle_data_cached = True
        await db.flush()

    return _candle_response(trade_id, symbol, frequency, trade, raw_candles, source=ds_source)


def _candle_response(trade_id, symbol, frequency, trade, candles, source: str) -> dict:
    def to_dict(c):
        if isinstance(c, CandleCache):
            return {
                "timestamp": c.timestamp.isoformat(),
                "open": c.open, "high": c.high,
                "low":  c.low,  "close": c.close, "volume": c.volume,
            }
        return c  # already a dict

    return {
        "trade_id":    str(trade_id),
        "symbol":      symbol,
        "frequency":   frequency,
        "entry_time":  trade.entry_time.isoformat(),
        "exit_time":   trade.exit_time.isoformat() if trade.exit_time else None,
        "entry_price": trade.entry_price,
        "exit_price":  trade.exit_price,
        "side":        trade.side,
        "candles":     [to_dict(c) for c in candles],
        "source":      source,
    }


# ── Raindrop replay ───────────────────────────────────────────────────────────

@router.get("/{trade_id}/raindrops")
async def get_raindrop_data(
    trade_id: UUID,
    bucket_seconds: int = Query(30, ge=5, le=300),
    db: AsyncSession = Depends(get_db),
):
    """
    Fetch raindrop chart data for a trade's replay window.

    Each raindrop bar shows:
      - first_half_vwap / second_half_vwap within the time bucket
      - high / low of midprices (bid+ask)/2 in the bucket
      - pressure: "buy" | "sell" | "neutral"

    Requires tick data from the data-service (dukascopy ~608 US stocks, or
    Massive paid plan for all symbols).

    Returns 404 if the symbol has no tick coverage.
    """
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")
    if not trade.entry_time:
        raise HTTPException(status_code=400, detail="Trade has no entry time")

    symbol   = _resolve_symbol(trade)
    start_dt = trade.entry_time - timedelta(minutes=REPLAY_PRE_MINUTES)
    end_dt   = (trade.exit_time or trade.entry_time) + timedelta(minutes=REPLAY_POST_MINUTES)

    ticks = await _fetch_ticks_from_data_service(symbol, start_dt, end_dt)
    if not ticks:
        raise HTTPException(
            status_code=404,
            detail=(
                f"No tick data available for {symbol}. "
                "Raindrop charts require tick coverage. "
                "The data-service supports ~608 US stocks/ETFs via Dukascopy (free), "
                "or all symbols with a Massive paid plan."
            ),
        )

    raindrops = aggregate_raindrops(ticks, bucket_seconds)

    return {
        "trade_id":       str(trade_id),
        "symbol":         symbol,
        "bucket_seconds": bucket_seconds,
        "entry_time":     trade.entry_time.isoformat(),
        "exit_time":      trade.exit_time.isoformat() if trade.exit_time else None,
        "entry_price":    trade.entry_price,
        "exit_price":     trade.exit_price,
        "side":           trade.side,
        "tick_count":     len(ticks),
        "raindrops": [
            {
                "timestamp":        rd.timestamp,
                "high":             rd.high,
                "low":              rd.low,
                "first_half_vwap":  rd.first_half_vwap,
                "second_half_vwap": rd.second_half_vwap,
                "volume":           rd.volume,
                "pressure":         rd.pressure,
            }
            for rd in raindrops
        ],
    }
