"""Finnhub upstream trade-stream manager.

One connection to ``wss://ws.finnhub.io``; incremental subscribe/unsubscribe per
symbol (50-symbol free budget). Idles + retries when no key is configured.
"""
from __future__ import annotations

import asyncio
import json
import logging

import websockets

from app.core.database import AsyncSessionLocal
from app.core.key_resolver import resolve_key
from app.services.feed_base import BaseTradeFeed

logger = logging.getLogger(__name__)

WS_URL = "wss://ws.finnhub.io"


class FinnhubFeed(BaseTradeFeed):
    name = "finnhub"

    async def _resolve_key(self) -> str:
        async with AsyncSessionLocal() as db:
            return await resolve_key("finnhub", db)

    async def _on_added(self, symbol: str) -> None:
        await self._send(json.dumps({"type": "subscribe", "symbol": symbol}))

    async def _on_removed(self, symbol: str) -> None:
        await self._send(json.dumps({"type": "unsubscribe", "symbol": symbol}))

    async def _run(self) -> None:
        backoff = 1.0
        while not self._stopping:
            key = await self._resolve_key()
            if not key:
                await asyncio.sleep(30)
                continue
            try:
                async with websockets.connect(f"{WS_URL}?token={key}", ping_interval=20) as ws:
                    self._ws = ws
                    backoff = 1.0
                    await self._resubscribe_all()
                    async for raw in ws:
                        await self._on_message(raw)
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001
                logger.info("finnhub_feed: dropped (%s); reconnecting in %.0fs", exc, backoff)
            finally:
                self._ws = None
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30.0)

    async def _on_message(self, raw: str) -> None:
        try:
            msg = json.loads(raw)
        except (ValueError, TypeError):
            return
        if msg.get("type") != "trade":
            return
        for t in msg.get("data", []):
            await self._fanout(t.get("s"), t.get("p"), t.get("v"), t.get("t"))
