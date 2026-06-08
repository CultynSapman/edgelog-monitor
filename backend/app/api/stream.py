"""Client-facing WebSocket route for the live trade stream.

Registered at ``/api/intelligence/stream``. Clients send
``{"action":"subscribe","symbol":"AAPL"}`` / ``{"action":"unsubscribe",...}`` and
receive ``{"symbol","price","volume","timestamp"}`` trade messages fanned out from
the singleton Finnhub feed.
"""
import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.services.live_feed import feed
from app.services.warm_set import warm_set

logger = logging.getLogger(__name__)
router = APIRouter()


@router.websocket("/stream")
async def stream(ws: WebSocket):
    await ws.accept()
    try:
        while True:
            msg = await ws.receive_json()
            action = msg.get("action")
            symbol = (msg.get("symbol") or "").strip()
            if not symbol:
                continue
            if action == "subscribe":
                warm_set.mark_viewed(symbol)   # keep this symbol warm after you navigate away
                await feed.subscribe(ws, symbol)
            elif action == "unsubscribe":
                await feed.unsubscribe(ws, symbol)
    except WebSocketDisconnect:
        pass
    except Exception as exc:  # noqa: BLE001
        logger.info("stream: client error: %s", exc)
    finally:
        await feed.remove_client(ws)
