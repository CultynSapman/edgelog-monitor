"""Shared HTTP helper for provider adapters."""
from __future__ import annotations

import logging

import httpx

logger = logging.getLogger(__name__)


async def get_json(
    url: str,
    *,
    params: dict | None = None,
    headers: dict | None = None,
    timeout: float = 20.0,
) -> dict | list | None:
    """GET → parsed JSON, or ``None`` on any HTTP/transport/parse failure.

    Providers treat ``None`` as "can't fulfill" so the router falls through.
    """
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(url, params=params, headers=headers)
        if resp.status_code != 200:
            logger.info("provider GET %s → HTTP %s", url, resp.status_code)
            return None
        return resp.json()
    except Exception as exc:  # noqa: BLE001 — any failure means "fall through"
        logger.info("provider GET %s failed: %s", url, exc)
        return None
