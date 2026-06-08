"""Tradier upstream trade-stream manager.

Flow: POST /v1/markets/events/session (Bearer token) → sessionid, then connect
``wss://ws.tradier.com/v1/markets/events`` and send the full symbol set
``{symbols, filter:["trade"], sessionid, linebreak:true}``. Tradier's subscription
is full-set (not incremental), so every add/remove re-sends the whole list.

Streams hundreds of symbols, tick-level, real-time consolidated — for brokerage
account holders. Only connects while ≥1 symbol is subscribed (one session/account).
"""
from __future__ import annotations

import asyncio
import json
import logging

import httpx
import websockets

from app.core.database import AsyncSessionLocal
from app.core.key_resolver import resolve_key
from app.services.feed_base import BaseTradeFeed

logger = logging.getLogger(__name__)

REST = "https://api.tradier.com/v1"
WS_URL = "wss://ws.tradier.com/v1/markets/events"


class TradierFeed(BaseTradeFeed):
    name = "tradier"

    def __init__(self) -> None:
        super().__init__()
        self._sessionid: str | None = None
        self._last_cvol: dict[str, float] = {}   # symbol → last cumulative volume (for per-trade delta)

    async def _resolve_key(self) -> str:
        async with AsyncSessionLocal() as db:
            return await resolve_key("tradier", db)

    async def _create_session(self, token: str) -> str | None:
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                resp = await client.post(
                    f"{REST}/markets/events/session",
                    headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
                )
            if resp.status_code != 200:
                logger.info("tradier_feed: session create HTTP %s", resp.status_code)
                return None
            return (resp.json().get("stream") or {}).get("sessionid")
        except Exception as exc:  # noqa: BLE001
            logger.info("tradier_feed: session create failed: %s", exc)
            return None

    async def _sync(self) -> None:
        """Re-send the full symbol set (Tradier subscriptions are full-set)."""
        syms = self._symbols()
        if not syms or self._ws is None or not self._sessionid:
            return
        await self._send(json.dumps({
            "symbols": syms, "filter": ["trade"],
            "sessionid": self._sessionid, "linebreak": True,
        }))

    async def _on_added(self, symbol: str) -> None:
        await self._sync()

    async def _on_removed(self, symbol: str) -> None:
        if self._symbols():
            await self._sync()
        elif self._ws is not None:
            try:
                await self._ws.close()   # no symbols left → drop the session
            except Exception:  # noqa: BLE001
                pass

    async def _run(self) -> None:
        backoff = 1.0
        while not self._stopping:
            token = await self._resolve_key()
            if not token:
                await asyncio.sleep(30)
                continue
            if not self._symbols():
                await asyncio.sleep(1)   # nothing to stream yet
                continue

            self._sessionid = await self._create_session(token)
            if not self._sessionid:
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 30.0)
                continue

            try:
                async with websockets.connect(WS_URL, ping_interval=20) as ws:
                    self._ws = ws
                    backoff = 1.0
                    await self._sync()
                    async for raw in ws:
                        await self._on_message(raw)
                        if not self._symbols():
                            break  # last symbol removed → close + idle
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001
                logger.info("tradier_feed: dropped (%s); reconnecting in %.0fs", exc, backoff)
            finally:
                self._ws = None
                self._sessionid = None
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30.0)

    async def _on_message(self, raw: str) -> None:
        # linebreak:true → frames may carry multiple newline-delimited JSON objects
        for line in raw.split("\n"):
            line = line.strip()
            if not line:
                continue
            try:
                m = json.loads(line)
            except (ValueError, TypeError):
                continue
            if m.get("type") != "trade":
                continue
            try:
                price = float(m["price"]) if m.get("price") not in (None, "") else None
                cvol = float(m["cvol"]) if m.get("cvol") not in (None, "") else None
                ts = int(m["date"]) if m.get("date") not in (None, "") else None
            except (ValueError, TypeError):
                continue
            # Tradier's trade ``size`` is an aggregate, not the print size; ``cvol`` is the
            # cumulative session volume. Emit the per-trade delta as the real volume
            # (first print of a symbol can't be deltaed → 0). Resets/new-day → clamp ≥ 0.
            sym = m.get("symbol")
            volume = None
            if cvol is not None and sym:
                prev = self._last_cvol.get(sym)
                self._last_cvol[sym] = cvol
                volume = max(0.0, cvol - prev) if prev is not None else 0.0
            await self._fanout(sym, price, volume, ts)
