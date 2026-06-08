"""API-key management: list/set/clear provider keys.

Keys set here are encrypted and stored in the ``api_keys`` table, overriding the
corresponding ``.env`` value. Raw key values are never returned — only a masked
display and the resolved source (db|env|unset).
"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_token
from app.core.config import settings
from app.core.database import get_db
from app.core import key_resolver
from app.core.key_resolver import PROVIDERS, encrypt, invalidate_cache
from app.models.api_key import ApiKeyConfig
from app.services import monitor as monitor_svc
from app.services.live_feed import feed

router = APIRouter(dependencies=[Depends(require_token)])

# Providers whose key change should re-select the live trade-stream upstream.
_FEED_PROVIDERS = {"tradier", "finnhub"}


class ApiKeyUpdate(BaseModel):
    value: str            # primary key
    secondary: str = ""   # e.g. Alpaca API secret


def _mask(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 4:
        return "••••"
    return "••••" + value[-4:]


# ── Self-hosted alerts monitor (push target) ──────────────────────────────────
class MonitorConfig(BaseModel):
    enabled: bool | None = None
    url: str | None = None
    token: str | None = None      # write-only; omit/blank to keep the existing token


@router.get("/monitor")
async def get_monitor(db: AsyncSession = Depends(get_db)):
    """Push-to-monitor config (no raw token — masked + a 'configured' flag)."""
    cfg = await monitor_svc.get_config(db)
    return {"enabled": cfg["enabled"], "url": cfg["url"],
            "configured": bool(cfg["token"]), "token_masked": _mask(cfg["token"])}


@router.put("/monitor")
async def set_monitor(body: MonitorConfig, db: AsyncSession = Depends(get_db)):
    await monitor_svc.set_config(db, enabled=body.enabled, url=body.url, token=body.token)
    await db.commit()
    cfg = await monitor_svc.get_config(db)
    return {"status": "ok", "enabled": cfg["enabled"], "url": cfg["url"],
            "configured": bool(cfg["token"])}


@router.post("/monitor/test")
async def test_monitor(db: AsyncSession = Depends(get_db)):
    cfg = await monitor_svc.get_config(db)
    if not cfg["url"]:
        raise HTTPException(status_code=400, detail="No monitor server URL configured")
    ok, detail = await monitor_svc.ping(cfg["url"], cfg["token"])
    return {"ok": ok, "detail": detail}


@router.get("/api-keys")
async def list_api_keys(db: AsyncSession = Depends(get_db)):
    """All providers with masked key + source (db|env|unset). No raw values."""
    out = []
    for provider, meta in PROVIDERS.items():
        row = await db.get(ApiKeyConfig, provider)
        env_val = getattr(settings, meta["env"], "")
        if row and row.encrypted_value:
            source = "db"
        elif env_val:
            source = "env"
        else:
            source = "unset"
        # resolve the effective value just for masking (never returned raw)
        effective = await key_resolver.resolve_key(provider, db)
        secondary = await key_resolver.resolve_secondary(provider, db)
        out.append({
            "provider": provider,
            "label": meta["label"],
            "category": meta.get("category", "data"),
            "primary_label": meta.get("primary_label", "API key"),
            "secondary_label": meta.get("secondary_label", "API secret"),
            "hint": meta.get("hint", ""),
            "source": source,
            "masked": _mask(effective),
            "configured": bool(effective),
            "has_secondary": meta["secondary_env"] is not None,
            "secondary_masked": _mask(secondary) if meta["secondary_env"] else "",
        })
    return {"providers": out}


@router.put("/api-keys/{provider}")
async def set_api_key(provider: str, body: ApiKeyUpdate, db: AsyncSession = Depends(get_db)):
    """Encrypt + store a provider key in the DB (overrides .env)."""
    meta = PROVIDERS.get(provider)
    if not meta:
        raise HTTPException(status_code=404, detail=f"Unknown provider: {provider}")

    value = (body.value or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="value must not be empty")

    row = await db.get(ApiKeyConfig, provider)
    if row is None:
        row = ApiKeyConfig(provider=provider)
        db.add(row)

    row.encrypted_value = encrypt(value)
    secondary = (body.secondary or "").strip()
    if meta["secondary_env"] and secondary:
        row.encrypted_secondary = encrypt(secondary)

    await db.flush()
    invalidate_cache(provider)
    if provider in _FEED_PROVIDERS:
        await db.commit()        # make the key visible to reload()'s own session
        await feed.reload()
    return {"status": "ok", "provider": provider, "source": "db"}


@router.delete("/api-keys/{provider}")
async def clear_api_key(provider: str, db: AsyncSession = Depends(get_db)):
    """Remove the DB override (reverts to .env fallback)."""
    if provider not in PROVIDERS:
        raise HTTPException(status_code=404, detail=f"Unknown provider: {provider}")
    row = await db.get(ApiKeyConfig, provider)
    if row is not None:
        await db.delete(row)
    invalidate_cache(provider)
    if provider in _FEED_PROVIDERS:
        await db.commit()        # make the removal visible to reload()'s own session
        await feed.reload()
    return {"status": "ok", "provider": provider}
