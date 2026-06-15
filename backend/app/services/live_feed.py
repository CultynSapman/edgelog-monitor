"""Live-feed facade: picks the active upstream trade stream.

Prefers **Tradier** when a token is configured (hundreds of symbols, tick-level,
real-time consolidated), otherwise falls back to **Finnhub** (50-symbol free,
consolidated, no account needed). The client WS route and the frontend hook talk
only to this facade, so the choice is transparent to them.

Switching at runtime (e.g. adding a Tradier token via Settings) is handled by
``reload()``; existing open charts pick up the new upstream on their next
symbol/timeframe change. Setting ``TRADIER_API_KEY`` in ``.env`` avoids that by
selecting Tradier at boot.
"""
from __future__ import annotations

import asyncio
import logging

from starlette.websockets import WebSocket

import httpx

from app.core.database import AsyncSessionLocal
from app.core.key_resolver import resolve_key
from app.services.feed_base import BaseTradeFeed
from app.services.finnhub_feed import FinnhubFeed
from app.services.tradier_feed import TradierFeed

logger = logging.getLogger(__name__)

TRADIER_SESSION_URL = "https://api.tradier.com/v1/markets/events/session"


class LiveFeed:
    def __init__(self) -> None:
        self._finnhub = FinnhubFeed()
        self._tradier = TradierFeed()
        self._active: BaseTradeFeed | None = None
        self._held: set[str] = set()   # desired background warm set (survives upstream switch)
        self._lock = asyncio.Lock()

    async def _pick(self) -> BaseTradeFeed:
        async with AsyncSessionLocal() as db:
            token = await resolve_key("tradier", db)
        # Only use Tradier if the token can actually open a streaming session — otherwise a
        # present-but-unentitled token would silently break the live feed. Fall back to Finnhub.
        if token and await self._tradier_usable(token):
            return self._tradier
        if token:
            logger.info("live_feed: Tradier token present but streaming not entitled — using Finnhub")
        return self._finnhub

    @staticmethod
    async def _tradier_usable(token: str) -> bool:
        try:
            async with httpx.AsyncClient(timeout=8) as c:
                r = await c.post(TRADIER_SESSION_URL,
                                 headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
            return r.status_code == 200
        except Exception:  # noqa: BLE001
            return False

    async def _ensure_active(self) -> BaseTradeFeed:
        if self._active is None:
            async with self._lock:
                if self._active is None:
                    self._active = await self._pick()
                    self._active.start()
                    logger.info("live_feed: active upstream = %s", self._active.name)
        return self._active

    def start(self) -> None:
        asyncio.create_task(self._ensure_active())

    async def stop(self) -> None:
        await self._finnhub.stop()
        await self._tradier.stop()

    async def reload(self) -> None:
        """Re-evaluate the upstream after a key change."""
        async with self._lock:
            new = await self._pick()
            if new is self._active:
                return
            old = self._active
            self._active = new
            new.start()
            held = set(self._held)
            logger.info("live_feed: switched upstream → %s", new.name)
        # Re-apply the background warm set so it survives an upstream switch.
        for sym in held:
            await new.hold(sym)
        if old is not None:
            await old.stop()

    async def subscribe(self, client: WebSocket, symbol: str) -> None:
        feed = await self._ensure_active()
        await feed.subscribe(client, symbol)

    async def unsubscribe(self, client: WebSocket, symbol: str) -> None:
        feed = await self._ensure_active()
        await feed.unsubscribe(client, symbol)

    async def remove_client(self, client: WebSocket) -> None:
        # remove from both — the active upstream may have switched mid-session
        await self._finnhub.remove_client(client)
        await self._tradier.remove_client(client)

    # ── in-process trade listeners (e.g. the alert evaluator) ────────────────
    def add_listener(self, cb) -> None:
        # both subfeeds — survives an upstream switch (only the active one emits)
        self._finnhub.add_listener(cb)
        self._tradier.add_listener(cb)

    def remove_listener(self, cb) -> None:
        self._finnhub.remove_listener(cb)
        self._tradier.remove_listener(cb)

    # ── background warm set (managed by warm_set) ────────────────────────────
    async def hold(self, symbol: str) -> None:
        symbol = symbol.upper()
        self._held.add(symbol)
        feed = await self._ensure_active()
        await feed.hold(symbol)

    async def release(self, symbol: str) -> None:
        symbol = symbol.upper()
        self._held.discard(symbol)
        # release on both — the active upstream may have switched since it was held
        await self._finnhub.release(symbol)
        await self._tradier.release(symbol)


# module-level singleton used by the client WS route and lifespan
feed = LiveFeed()
