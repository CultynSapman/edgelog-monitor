"""Warm-set manager.

Keeps a **bounded** set of symbols streaming in the background (via ``feed.hold``) so the
tick recorder can buffer them for the gap-fill / navigation continuity. The desired set is:

    active-alert symbols  ∪  live-watchlist symbols  ∪  recently-viewed (TTL)

prioritized **alerts > viewed > watchlist** and truncated to ``LIVE_RECORD_CAP``. Alerts are
never evicted (they're monitored anyway); watchlists fill the remaining capacity. Reconciles
on a timer and on demand (``mark_viewed``). Same start()/stop() lifecycle as the feed/evaluator.
"""
from __future__ import annotations

import asyncio
import logging
import time

from sqlalchemy import select

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.models.price_alert import PriceAlert
from app.models.watchlist import Watchlist, WatchlistItem
from app.services.live_feed import feed
from app.services.tick_recorder import recorder

logger = logging.getLogger(__name__)

_RECONCILE_SECONDS = 30


class WarmSetManager:
    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._stopping = False
        self._viewed: dict[str, float] = {}   # symbol → last-view epoch
        self._held: set[str] = set()          # symbols currently held warm
        self._truncated = False               # last reconcile hit the cap

    @property
    def _cap(self) -> int:
        return max(0, int(getattr(settings, "LIVE_RECORD_CAP", 200)))

    @property
    def _ttl(self) -> int:
        return max(60, int(getattr(settings, "LIVE_VIEWED_TTL_MIN", 20)) * 60)

    # ── public ───────────────────────────────────────────────────────────────
    def mark_viewed(self, symbol: str | None) -> None:
        if symbol:
            self._viewed[symbol.upper()] = time.time()

    def status(self) -> dict:
        buf = recorder.stats()
        return {
            "enabled": bool(getattr(settings, "LIVE_RECORD_ENABLED", True)),
            "count": len(self._held),
            "cap": self._cap,
            "truncated": self._truncated,
            "symbols": sorted(self._held),
            "buffered_symbols": len(buf),         # symbols with live buffer data
            "buffered_bars": sum(buf.values()),   # total 1s bars buffered
        }

    # ── lifecycle ─────────────────────────────────────────────────────────────
    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stopping = False
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        self._stopping = True
        if self._task is not None:
            self._task.cancel()
        self._task = None

    async def _run(self) -> None:
        while not self._stopping:
            try:
                await self.reconcile()
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001
                logger.warning("warm_set: reconcile failed: %s", exc)
            await asyncio.sleep(_RECONCILE_SECONDS)

    # ── core ──────────────────────────────────────────────────────────────────
    async def _desired(self) -> tuple[set[str], bool]:
        if not getattr(settings, "LIVE_RECORD_ENABLED", True):
            return set(), False

        now = time.time()
        ttl = self._ttl
        self._viewed = {s: t for s, t in self._viewed.items() if now - t < ttl}
        viewed_syms = [s for s, _ in sorted(self._viewed.items(), key=lambda kv: kv[1], reverse=True)]

        async with AsyncSessionLocal() as db:
            alert_syms = sorted({
                (s or "").upper()
                for (s,) in (await db.execute(
                    select(PriceAlert.symbol).where(PriceAlert.active.is_(True))
                )).all() if s
            })
            live_wl_syms = [
                (s or "").upper()
                for (s,) in (await db.execute(
                    select(WatchlistItem.symbol)
                    .join(Watchlist, Watchlist.id == WatchlistItem.watchlist_id)
                    .where(Watchlist.live.is_(True))
                    .order_by(Watchlist.position, WatchlistItem.created_at)
                )).all() if s
            ]

        cap = self._cap
        chosen: list[str] = []
        seen: set[str] = set()
        truncated = False
        for group in (alert_syms, viewed_syms, live_wl_syms):   # priority order
            for s in group:
                if s in seen:
                    continue
                if len(chosen) >= cap:
                    truncated = True
                    break
                chosen.append(s)
                seen.add(s)
        return set(chosen), truncated

    async def reconcile(self) -> None:
        want, truncated = await self._desired()
        self._truncated = truncated
        for sym in want - self._held:
            await feed.hold(sym)
        for sym in self._held - want:
            await feed.release(sym)
        self._held = want


# module-level singleton
warm_set = WarmSetManager()
