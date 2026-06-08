"""Monitor-server push config + proxy (computer side).

When the user enables "push alerts to my self-hosted monitor", this stores the target
server URL + shared token (encrypted, in the ``api_keys`` table) and an enabled flag, and
forwards alert operations to that server. Rows are read directly because the ``monitor``
pseudo-provider isn't in the ``key_resolver`` PROVIDERS registry.

Layout (both rows in ``api_keys``):
    provider="monitor"          → encrypted_value = server URL, encrypted_secondary = token
    provider="monitor_enabled"  → encrypted_value = "1" | "0"
"""
from __future__ import annotations

import logging

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import decrypt, encrypt
from app.models.api_key import ApiKeyConfig

logger = logging.getLogger(__name__)

_URL_ROW = "monitor"
_ENABLED_ROW = "monitor_enabled"


def _dec(blob) -> str:
    if not blob:
        return ""
    try:
        return decrypt(blob)
    except Exception:  # noqa: BLE001 — bad/again-encrypted token → treat as unset
        return ""


# ── config ────────────────────────────────────────────────────────────────────
async def get_config(db: AsyncSession) -> dict:
    """{enabled, url, token}. ``enabled`` is True only when a URL is also set."""
    url_row = await db.get(ApiKeyConfig, _URL_ROW)
    en_row = await db.get(ApiKeyConfig, _ENABLED_ROW)
    url = _dec(url_row.encrypted_value).rstrip("/") if url_row else ""
    token = _dec(url_row.encrypted_secondary) if url_row else ""
    enabled = (_dec(en_row.encrypted_value) == "1") if en_row else False
    return {"enabled": bool(enabled and url), "url": url, "token": token}


async def set_config(db: AsyncSession, *, enabled: bool | None = None,
                     url: str | None = None, token: str | None = None) -> None:
    if url is not None or token:
        row = await db.get(ApiKeyConfig, _URL_ROW)
        if row is None:
            row = ApiKeyConfig(provider=_URL_ROW)
            db.add(row)
        if url is not None:
            row.encrypted_value = encrypt(url.strip())
        if token:                          # only overwrite the token when a new one is given
            row.encrypted_secondary = encrypt(token.strip())
    if enabled is not None:
        erow = await db.get(ApiKeyConfig, _ENABLED_ROW)
        if erow is None:
            erow = ApiKeyConfig(provider=_ENABLED_ROW)
            db.add(erow)
        erow.encrypted_value = encrypt("1" if enabled else "0")
    await db.flush()


# ── proxy ─────────────────────────────────────────────────────────────────────
def _headers(cfg: dict) -> dict:
    return {"Authorization": f"Bearer {cfg['token']}"} if cfg.get("token") else {}


async def relay(method: str, path: str, cfg: dict, *, json=None, params=None):
    """Forward an alert op to the monitor server and return its JSON (raises on failure)."""
    from fastapi import HTTPException
    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.request(method, f"{cfg['url']}{path}", json=json, params=params,
                                headers=_headers(cfg))
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Monitor server unreachable: {exc}")
    if r.status_code >= 400:
        detail = r.text[:200]
        raise HTTPException(status_code=r.status_code, detail=f"Monitor server: {detail}")
    return r.json() if r.content else {"status": "ok"}


async def ping(url: str, token: str) -> tuple[bool, str]:
    """Reachability + token check against the monitor's protected alerts endpoint."""
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.get(f"{url.rstrip('/')}/api/alerts", headers=headers)
    except Exception as exc:  # noqa: BLE001
        return False, f"unreachable: {exc}"
    if r.status_code == 200:
        return True, "OK"
    if r.status_code == 401:
        return False, "reachable, but token rejected"
    return False, f"HTTP {r.status_code}"
