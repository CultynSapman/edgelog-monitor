"""Multi-provider router with atomic quota accounting.

Routes each ``data_type`` to an ordered list of providers (cheapest/most-generous
free tier first, paid Polygon last), tracking per-provider day/minute quotas with a
single ``asyncio.Lock`` so concurrent requests can never overshoot a cap. Counters
live in-process and are persisted (debounced) to a JSON file so daily counts survive
restarts.

Multi-worker caveat: counters are per-process. The backend runs a single uvicorn
worker, so this is correct as-is; scaling out would require a shared store
(Postgres ``SELECT … FOR UPDATE`` or Redis ``INCR``).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.providers import (
    alphavantage, alpaca, benzinga, finnhub, fmp, fred, polygon, tradier, twelve_data,
)

logger = logging.getLogger(__name__)

# ── Provider registry ─────────────────────────────────────────────────────────
_PROVIDERS = {
    "alphavantage": alphavantage,
    "alpaca": alpaca,
    "benzinga": benzinga,
    "finnhub": finnhub,
    "fmp": fmp,
    "fred": fred,
    "polygon": polygon,
    "tradier": tradier,
    "twelve_data": twelve_data,
}

# ── Routing: data_type → ordered providers (free/generous first, paid last) ────
ROUTING: dict[str, list[str]] = {
    "candles":       ["polygon", "alpaca", "twelve_data"],   # chart candles use candle_assembler, not this
    "quote":         ["tradier", "finnhub", "alpaca", "twelve_data"],
    "technical":     ["twelve_data"],
    "news":          ["finnhub", "benzinga", "alphavantage", "polygon"],
    "insiders":      ["finnhub", "fmp", "alphavantage"],     # sec_edgar prepended in phase 2
    "institutional": ["fmp", "alphavantage"],                # sec_edgar prepended in phase 2
    "financials":    ["fmp", "alphavantage", "polygon"],
    "transcripts":   ["fmp", "alphavantage"],
    "options":       ["alphavantage", "polygon"],
    "options_flow":  ["benzinga"],
    "economic":      ["fred", "alphavantage"],
    "earnings":      ["finnhub", "fmp", "polygon"],
    "ipo":           ["finnhub", "alphavantage"],
    "top_movers":    ["alphavantage", "polygon"],
}

# ── Quotas (hard free-tier limits) ────────────────────────────────────────────
QUOTAS: dict[str, dict] = {
    "alpaca":       {"per_minute": None, "per_day": None},
    "twelve_data":  {"per_minute": 8,    "per_day": 800},
    "finnhub":      {"per_minute": 60,   "per_day": None},
    "fmp":          {"per_minute": None, "per_day": 250},
    "fred":         {"per_minute": None, "per_day": None},
    "alphavantage": {"per_minute": 5,    "per_day": 25},
    "benzinga":     {"per_minute": None, "per_day": None},
    "tradier":      {"per_minute": None, "per_day": None},
    "polygon":      {"per_minute": None, "per_day": None},
}

# Minimum spacing between calls (avoid tripping a provider's own 429) — seconds.
MIN_INTERVAL = {"alphavantage": 12.0}

QUOTA_FILE = os.path.join(settings.TOKENS_DIR or ".", "provider_quotas.json")

# ── State ─────────────────────────────────────────────────────────────────────
_quota_lock = asyncio.Lock()
_counters: dict[str, dict] = {}
_last_flush = 0.0
_pace_locks: dict[str, asyncio.Lock] = {p: asyncio.Lock() for p in MIN_INTERVAL}
_last_call: dict[str, float] = {}


def _now_day() -> str:
    return datetime.now(tz=timezone.utc).strftime("%Y-%m-%d")


def _now_minute() -> str:
    return datetime.now(tz=timezone.utc).strftime("%Y-%m-%d %H:%M")


def _blank(provider: str) -> dict:
    return {"calls_today": 0, "day": _now_day(), "calls_this_minute": 0, "minute": _now_minute()}


def _roll_windows(c: dict) -> None:
    today, minute = _now_day(), _now_minute()
    if c.get("day") != today:
        c["day"], c["calls_today"] = today, 0
    if c.get("minute") != minute:
        c["minute"], c["calls_this_minute"] = minute, 0


# ── Persistence (best-effort, debounced) ──────────────────────────────────────
def load_quotas() -> None:
    global _counters
    try:
        with open(QUOTA_FILE, "r", encoding="utf-8") as fh:
            _counters = json.load(fh)
        logger.info("provider_router: loaded quota counters from %s", QUOTA_FILE)
    except FileNotFoundError:
        _counters = {}
    except Exception as exc:  # noqa: BLE001
        logger.warning("provider_router: could not load quotas: %s", exc)
        _counters = {}


def flush_quotas() -> None:
    global _last_flush
    try:
        os.makedirs(os.path.dirname(QUOTA_FILE) or ".", exist_ok=True)
        with open(QUOTA_FILE, "w", encoding="utf-8") as fh:
            json.dump(_counters, fh)
        _last_flush = time.monotonic()
    except Exception as exc:  # noqa: BLE001
        logger.warning("provider_router: could not flush quotas: %s", exc)


def _maybe_flush() -> None:
    if time.monotonic() - _last_flush > 1.0:
        flush_quotas()


# ── Reservation ───────────────────────────────────────────────────────────────
async def _check_and_reserve(provider: str) -> bool:
    """Atomically check quota AND reserve a slot. False if exhausted/unknown."""
    q = QUOTAS.get(provider)
    if q is None:
        return False
    async with _quota_lock:
        c = _counters.setdefault(provider, _blank(provider))
        _roll_windows(c)
        if q["per_day"] is not None and c["calls_today"] >= q["per_day"]:
            return False
        if q["per_minute"] is not None and c["calls_this_minute"] >= q["per_minute"]:
            return False
        c["calls_today"] += 1
        c["calls_this_minute"] += 1
        return True


async def _release(provider: str) -> None:
    """Give back a reserved slot when the provider couldn't serve the request."""
    async with _quota_lock:
        c = _counters.get(provider)
        if c:
            c["calls_today"] = max(0, c["calls_today"] - 1)
            c["calls_this_minute"] = max(0, c["calls_this_minute"] - 1)


async def _pace(provider: str) -> None:
    interval = MIN_INTERVAL.get(provider)
    if not interval:
        return
    async with _pace_locks[provider]:
        wait = interval - (time.monotonic() - _last_call.get(provider, 0.0))
        if wait > 0:
            await asyncio.sleep(wait)
        _last_call[provider] = time.monotonic()


# ── Public API ────────────────────────────────────────────────────────────────
async def get(data_type: str, *, db: AsyncSession, **kwargs) -> dict:
    """Route ``data_type`` through its provider chain. Returns
    ``{"data": <payload>, "provider": <name>}`` from the first provider that serves it.
    Raises 503 when every provider is exhausted/unable.
    """
    chain = ROUTING.get(data_type)
    if not chain:
        raise HTTPException(status_code=400, detail=f"Unknown data_type: {data_type}")

    for name in chain:
        mod = _PROVIDERS.get(name)
        if mod is None:
            continue
        if not await _check_and_reserve(name):
            continue
        await _pace(name)
        try:
            result = await mod.fetch(data_type, db=db, **kwargs)
        except Exception as exc:  # noqa: BLE001
            logger.info("provider %s fetch(%s) raised: %s", name, data_type, exc)
            result = None
        if result is not None:
            _maybe_flush()
            return {"data": result, "provider": name}
        await _release(name)

    raise HTTPException(
        status_code=503,
        detail={"error": "all_providers_exhausted", "data_type": data_type},
    )


def quota_status() -> dict:
    """Snapshot of current counters + limits (for the debug/UI endpoint)."""
    out = {}
    for provider, q in QUOTAS.items():
        c = dict(_counters.get(provider, _blank(provider)))
        _roll_windows(c)
        out[provider] = {
            "calls_today": c["calls_today"],
            "per_day": q["per_day"],
            "calls_this_minute": c["calls_this_minute"],
            "per_minute": q["per_minute"],
        }
    return out
