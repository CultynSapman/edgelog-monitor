"""Drendel gap zones — server-side port of frontend ``utils/gapZones.ts``.

A gap is a daily price *band* (not a line):
  gap up   : curr.low  > prev.close  → band [prev.close (bottom) .. curr.low (top)]  → acts as SUPPORT
  gap down : curr.high < prev.close  → band [curr.high (bottom) .. prev.close (top)] → acts as RESISTANCE

Each zone runs a state machine as later daily bars arrive (unfilled → support/resistance,
shrinks as price closes inside it, → filled once a close crosses the far edge). Kept faithful
to ``gapZones.ts`` so alert zones equal the ones drawn on the chart.

``nearest_gap`` returns the closest still-open gap on the matching side so a "drops into a
support gap" alert condition can fire on ``bottom ≤ price ≤ top`` (price *enters* the band).
"""
from __future__ import annotations

import logging
import time as _time
from datetime import datetime, timedelta, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.services import provider_router

logger = logging.getLogger(__name__)

_EPS = 0.001                      # mirrors the float-noise epsilon in gapZones.ts
_cache: dict[str, tuple[float, list[dict]]] = {}   # symbol → (monotonic_ts, active zones)
_TTL = 600.0                      # gaps only change on a daily close


def _process_bar(g: dict, bar: dict) -> dict:
    """Advance one zone's state machine by one daily bar (mirrors processBar)."""
    g = dict(g)
    try:
        low, high, close = float(bar["low"]), float(bar["high"]), float(bar["close"])
    except (KeyError, TypeError, ValueError):
        return g
    if g["direction"] == "up":
        if low <= g["top"]:
            g["tested"] = True
        if close < g["bottom"]:
            g["state"] = "filled"
        elif close < g["top"]:
            g["top"] = close
            g["state"] = "support"
        elif g["tested"] and g["state"] == "unfilled":
            g["state"] = "support"
    else:
        if high >= g["bottom"]:
            g["tested"] = True
        if close > g["top"]:
            g["state"] = "filled"
        elif close > g["bottom"]:
            g["bottom"] = close
            g["state"] = "resistance"
        elif g["tested"] and g["state"] == "unfilled":
            g["state"] = "resistance"
    return g


def compute_gap_zones(candles: list[dict]) -> list[dict]:
    """All gap zones (incl. filled) from a daily candle series, mirroring computeGapZones."""
    all_zones: list[dict] = []
    active: list[dict] = []
    for i in range(1, len(candles)):
        prev, curr = candles[i - 1], candles[i]
        try:
            p_close = float(prev["close"])
            c_low, c_high = float(curr["low"]), float(curr["high"])
        except (KeyError, TypeError, ValueError):
            continue

        # update active gaps with the current bar
        nxt: list[dict] = []
        for gap in active:
            updated = _process_bar(gap, curr)
            for j, g in enumerate(all_zones):
                if g["id"] == updated["id"]:
                    all_zones[j] = updated
                    break
            if updated["state"] != "filled":
                nxt.append(updated)
        active = nxt

        # detect a new gap between prev and curr
        if c_low > p_close + _EPS:
            g = {"id": f"{i}u", "direction": "up", "state": "unfilled",
                 "top": c_low, "bottom": p_close, "tested": False}
            active.append(g)
            all_zones.append(g)
        elif c_high < p_close - _EPS:
            g = {"id": f"{i}d", "direction": "down", "state": "unfilled",
                 "top": p_close, "bottom": c_high, "tested": False}
            active.append(g)
            all_zones.append(g)
    return all_zones


async def _daily_candles(symbol: str, db: AsyncSession) -> list[dict]:
    today = datetime.now(timezone.utc).date()
    start = today - timedelta(days=420)   # ~16 months of sessions → captures nearby open gaps
    try:
        res = await provider_router.get(
            "candles", db=db, symbol=symbol.upper(),
            frequency="daily", start=start.isoformat(), end=today.isoformat(),
        )
        return res.get("data") or []
    except Exception as exc:  # noqa: BLE001
        logger.info("gaps: candle fetch failed for %s: %s", symbol, exc)
        return []


async def active_zones(symbol: str, db: AsyncSession) -> list[dict]:
    """Still-open (non-filled) gap zones for a symbol, TTL-cached."""
    key = symbol.upper()
    now = _time.monotonic()
    hit = _cache.get(key)
    if hit and (now - hit[0]) < _TTL:
        return hit[1]
    zones = [z for z in compute_gap_zones(await _daily_candles(symbol, db)) if z["state"] != "filled"]
    _cache[key] = (now, zones)
    return zones


async def nearest_gap(symbol: str, kind: str | None, price: float | None,
                      db: AsyncSession) -> dict | None:
    """The closest still-open gap on the matching side, or None.

    kind="support"    → gap-up bands that price can drop into (band at/below price).
    kind="resistance" → gap-down bands that price can rise into (band at/above price).
    """
    if price is None or kind not in ("support", "resistance"):
        return None
    direction = "up" if kind == "support" else "down"
    zones = await active_zones(symbol, db)
    if kind == "support":
        cands = [z for z in zones if z["direction"] == direction and z["bottom"] <= price + _EPS]
    else:
        cands = [z for z in zones if z["direction"] == direction and z["top"] >= price - _EPS]
    if not cands:
        return None

    def dist(z: dict) -> float:
        if z["bottom"] <= price <= z["top"]:
            return 0.0
        return min(abs(price - z["top"]), abs(price - z["bottom"]))

    best = min(cands, key=dist)
    return {"top": best["top"], "bottom": best["bottom"],
            "direction": best["direction"], "state": best["state"], "kind": kind}
