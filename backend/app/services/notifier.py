"""Push notifications for price alerts — ntfy and/or Pushover.

Sends to every channel that's configured (so a user can enable one or both).
Credentials resolve through the encrypted key store (key_resolver), falling back to
.env. Delivery failures are logged, never raised.
"""
from __future__ import annotations

import logging

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.key_resolver import resolve_key, resolve_secondary
from app.services import pushover_crypto

logger = logging.getLogger(__name__)

PUSHOVER_URL = "https://api.pushover.net/1/messages.json"


async def _send_ntfy(topic: str, token: str, title: str, message: str, url: str | None) -> bool:
    server = (settings.NTFY_SERVER or "https://ntfy.sh").rstrip("/")
    headers = {"Title": title}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if url:
        headers["Click"] = url
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.post(f"{server}/{topic}", content=message.encode("utf-8"), headers=headers)
        if resp.status_code >= 300:
            logger.warning("notifier: ntfy HTTP %s: %s", resp.status_code, resp.text[:200])
            return False
        return True
    except Exception as exc:  # noqa: BLE001
        logger.warning("notifier: ntfy send failed: %s", exc)
        return False


async def _send_pushover(token: str, user: str, title: str, message: str,
                         url: str | None, enc_key: str | None = None) -> bool:
    data = {"token": token, "user": user, "title": title, "message": message}
    if url:
        data["url"] = url
    # End-to-end encryption: encrypt the user-visible fields with the shared 256-bit key.
    if enc_key and pushover_crypto.is_valid_key(enc_key):
        try:
            for field in ("message", "title", "url"):
                if data.get(field):
                    data[field] = pushover_crypto.encrypt_field(data[field], enc_key)
            data["encrypted"] = "1"
        except Exception as exc:  # noqa: BLE001 — never block delivery on a crypto error
            logger.warning("notifier: pushover encryption failed, sending plaintext: %s", exc)
            data = {"token": token, "user": user, "title": title, "message": message}
            if url:
                data["url"] = url
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.post(PUSHOVER_URL, data=data)
        if resp.status_code >= 300:
            logger.warning("notifier: pushover HTTP %s: %s", resp.status_code, resp.text[:200])
            return False
        return True
    except Exception as exc:  # noqa: BLE001
        logger.warning("notifier: pushover send failed: %s", exc)
        return False


async def send_push(title: str, message: str, db: AsyncSession, *, url: str | None = None) -> list[str]:
    """Deliver to every configured channel. Returns the list of channels delivered to."""
    delivered: list[str] = []

    topic = await resolve_key("ntfy", db)
    if topic:
        ntfy_token = await resolve_secondary("ntfy", db)
        if await _send_ntfy(topic, ntfy_token, title, message, url):
            delivered.append("ntfy")

    po_token = await resolve_key("pushover", db)
    po_user = await resolve_secondary("pushover", db)
    if po_token and po_user:
        enc_key = await resolve_key("pushover_e2ee", db)
        if await _send_pushover(po_token, po_user, title, message, url, enc_key):
            delivered.append("pushover")

    if not delivered:
        logger.info("notifier: no push channel configured/delivered (title=%r)", title)
    return delivered


async def is_configured(db: AsyncSession) -> bool:
    if await resolve_key("ntfy", db):
        return True
    if await resolve_key("pushover", db) and await resolve_secondary("pushover", db):
        return True
    return False
