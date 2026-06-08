"""Candle assembly: Polygon history + a real-time gap-fill for the last ~15 minutes.

Polygon (your paid tier) is 15-min delayed, so the most recent ~15 minutes of bars are
missing on load. We backfill the ``last-Polygon-bar → now`` gap, preferring sources in
order:

1. **Tradier timesales** — authoritative real-time *consolidated* bars (true volume +
   per-bar ``vwap``); used whenever entitled and the interval is native (1/5/15-min).
2. **Tick recorder** — our own buffer of streamed ticks (consolidated ``cvol``), then
   **Alpaca IEX** — used as a fallback (Tradier unentitled, 30min/1H/4H, or empty window);
   Alpaca volume is IEX-only / understated.

Gap bars are tagged ``provisional`` with a ``source``. The live tip beyond the last gap
bar is animated by the WS (``useLiveCandle``). Reconciliation is implicit: re-calling
``assemble`` re-pulls Polygon, which by then has the now-settled bars with full
consolidated volume, replacing the provisional ones.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.providers import alpaca, polygon, tradier
from app.services.tick_recorder import recorder

logger = logging.getLogger(__name__)

# Frequencies where the 15-min gap matters (intraday). Daily/weekly don't gap-fill.
_INTRADAY = {"1min", "5min", "15min", "30min", "1H", "4H"}


def _parse(ts: str) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


async def assemble(
    symbol: str,
    frequency: str,
    from_date: str,
    to_date: str,
    *,
    db: AsyncSession,
) -> dict:
    """Return ``{symbol, frequency, candles}`` with Polygon history + Alpaca gap-fill.

    Response shape matches the legacy ``/research/candles`` endpoint; gap bars carry
    an extra ``provisional: true`` flag.
    """
    sym = symbol.upper()

    poly = await polygon.fetch("candles", db=db, symbol=sym, frequency=frequency,
                               start=from_date, end=to_date)
    candles: list[dict] = list(poly or [])

    # Only backfill the live gap for *current* intraday windows. Historical scroll-back
    # windows (to_date in the past) must return ONLY their requested range — otherwise
    # every scroll-back drags in a tail of bars up to "now", which overlaps already-loaded
    # data and breaks the chart's prepend/merge.
    today = datetime.now(tz=timezone.utc).date().isoformat()
    is_current = to_date >= today  # "YYYY-MM-DD" lexical compare == date compare
    if frequency in _INTRADAY and is_current:
        last_ts = _parse(candles[-1]["timestamp"]) if candles else None
        gap_start = (last_ts or datetime.now(tz=timezone.utc)).astimezone(timezone.utc).isoformat()

        # 1) Tradier timesales — authoritative real-time consolidated bars (true volume +
        #    per-bar vwap). Primary gap source whenever entitled and the interval is native
        #    to Tradier (1/5/15-min); makes the recent-window volume/VWAP accurate.
        ts_bars = None
        try:
            ts_bars = await tradier.fetch("timesales", db=db, symbol=sym,
                                          frequency=frequency, start=gap_start)
        except Exception as exc:  # noqa: BLE001
            logger.info("candle_assembler: tradier timesales failed for %s: %s", sym, exc)
            ts_bars = None

        if ts_bars:
            for bar in ts_bars:
                bts = _parse(bar["timestamp"])
                if bts is None or (last_ts is not None and bts <= last_ts):
                    continue
                candles.append({**bar, "provisional": True, "source": "tradier"})
        else:
            # 2) Fallback (Tradier unentitled, 30min/1H/4H interval, or empty window):
            #    recorded live ticks (consolidated cvol) preferred, Alpaca IEX backfills the rest.
            merged: dict[str, dict] = {}
            for bar in recorder.bars_since(sym, last_ts, frequency):
                merged[bar["timestamp"]] = {**bar, "provisional": True, "source": "live"}

            rec_start = recorder.coverage_start(sym)
            recorder_covers_gap = (
                bool(merged) and rec_start is not None and last_ts is not None and rec_start <= last_ts
            )
            if not recorder_covers_gap:
                try:
                    alp = await alpaca.fetch("candles", db=db, symbol=sym, frequency=frequency,
                                             start=gap_start)
                except Exception as exc:  # noqa: BLE001
                    logger.info("candle_assembler: alpaca gap-fill failed for %s: %s", sym, exc)
                    alp = None
                if alp:
                    for bar in alp:
                        bts = _parse(bar["timestamp"])
                        if bts is None or (last_ts is not None and bts <= last_ts):
                            continue
                        # normalize to Polygon's "+00:00" format so the frontend's
                        # string-keyed dedup matches at the live seam (Alpaca emits "Z")
                        key = bts.isoformat()
                        if key in merged:
                            continue   # recorder already has this bucket — keep the live bar
                        merged[key] = {
                            **bar, "timestamp": key, "vwap": bar.get("vwap"),
                            "provisional": True, "source": "alpaca",
                        }

            for key in sorted(merged):
                candles.append(merged[key])

    return {"symbol": sym, "frequency": frequency, "candles": candles}
