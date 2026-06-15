"""Base class for upstream trade-stream managers.

Holds the client registry, reference-counting, and fan-out logic shared by the
Finnhub and Tradier feeds. Subclasses implement the upstream specifics:
``_run`` (connect/read loop) and the subscribe hooks ``_on_added`` / ``_on_removed``
(Finnhub = incremental sub/unsub; Tradier = re-send the full symbol set).
"""
from __future__ import annotations

import asyncio
import json
import logging

from starlette.websockets import WebSocket

from app.services.tick_recorder import recorder

logger = logging.getLogger(__name__)


class BaseTradeFeed:
    name = "base"

    def __init__(self) -> None:
        self._subs: dict[str, set[WebSocket]] = {}   # symbol → client sockets
        self._holds: set[str] = set()                 # background-held symbols (no browser client)
        self._ws = None                               # upstream connection (set by subclass)
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()
        self._stopping = False
        # In-process trade consumers (e.g. the alert evaluator) — called for EVERY
        # trade, independent of browser clients. Sync + fast; must not block fan-out.
        self._listeners: set = set()

    def add_listener(self, cb) -> None:
        self._listeners.add(cb)

    def remove_listener(self, cb) -> None:
        self._listeners.discard(cb)

    # ── lifecycle ────────────────────────────────────────────────────────────
    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stopping = False
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        self._stopping = True
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:  # noqa: BLE001
                pass
        if self._task is not None:
            self._task.cancel()
        self._task = None

    # ── upstream send ────────────────────────────────────────────────────────
    async def _send(self, text: str) -> None:
        ws = self._ws
        if ws is None:
            return
        try:
            await ws.send(text)
        except Exception:  # noqa: BLE001
            pass

    def _symbols(self) -> list[str]:
        # Upstream subscription set = browser-subscribed ∪ background-held symbols.
        return list(set(self._subs.keys()) | self._holds)

    # ── fan-out to browser clients ───────────────────────────────────────────
    async def _fanout(self, symbol: str, price, volume, ts) -> None:
        # Record every trade into the rolling buffer first — background-held symbols
        # have no browser clients, so this must run before the no-clients early return.
        try:
            recorder.record(symbol, price, volume, ts)
        except Exception:  # noqa: BLE001
            pass
        # In-process consumers (alert evaluator) — every trade, before the client gate.
        for cb in self._listeners:
            try:
                cb(symbol, price, volume, ts)
            except Exception:  # noqa: BLE001
                pass
        clients = self._subs.get(symbol)
        if not clients:
            return
        out = {"symbol": symbol, "price": price, "volume": volume, "timestamp": ts}
        dead = []
        for client in list(clients):
            try:
                await client.send_json(out)
            except Exception:  # noqa: BLE001
                dead.append(client)
        for client in dead:
            await self._drop(symbol, client)

    # ── subscription API (called from the client WS route) ───────────────────
    async def subscribe(self, client: WebSocket, symbol: str) -> None:
        symbol = symbol.upper()
        async with self._lock:
            clients = self._subs.setdefault(symbol, set())
            # Newly active only if it wasn't already streaming (no clients AND not held).
            newly_active = len(clients) == 0 and symbol not in self._holds
            clients.add(client)
        if newly_active:
            await self._on_added(symbol)

    async def unsubscribe(self, client: WebSocket, symbol: str) -> None:
        await self._drop(symbol.upper(), client)

    # ── background holds (keep a symbol streaming with no browser client) ─────
    async def hold(self, symbol: str) -> None:
        symbol = symbol.upper()
        async with self._lock:
            newly_active = symbol not in self._holds and symbol not in self._subs
            self._holds.add(symbol)
        if newly_active:
            await self._on_added(symbol)

    async def release(self, symbol: str) -> None:
        symbol = symbol.upper()
        async with self._lock:
            had = symbol in self._holds
            self._holds.discard(symbol)
            still_subscribed = symbol in self._subs
        if had and not still_subscribed:
            await self._on_removed(symbol)

    async def remove_client(self, client: WebSocket) -> None:
        async with self._lock:
            symbols = [s for s, clients in self._subs.items() if client in clients]
        for symbol in symbols:
            await self._drop(symbol, client)

    async def _drop(self, symbol: str, client: WebSocket) -> None:
        async with self._lock:
            clients = self._subs.get(symbol)
            if not clients:
                return
            clients.discard(client)
            empty = len(clients) == 0
            if empty:
                self._subs.pop(symbol, None)
            held = symbol in self._holds
        # Keep streaming if a background hold still wants this symbol.
        if empty and not held:
            await self._on_removed(symbol)

    # ── re-subscribe everything after a (re)connect ──────────────────────────
    async def _resubscribe_all(self) -> None:
        for symbol in self._symbols():
            await self._on_added(symbol)

    # ── subclass hooks ───────────────────────────────────────────────────────
    async def _run(self) -> None:
        raise NotImplementedError

    async def _on_added(self, symbol: str) -> None:
        raise NotImplementedError

    async def _on_removed(self, symbol: str) -> None:
        raise NotImplementedError
