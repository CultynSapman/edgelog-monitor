"""Provider API-key resolution: DB override → .env fallback.

A key set via the Settings page (encrypted in the ``api_keys`` table) takes
priority over the corresponding ``*_API_KEY`` env/settings value. Encryption uses
Fernet with a key derived from ``SECRET_KEY``.
"""
from __future__ import annotations

import base64
import hashlib
import logging
import time

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.api_key import ApiKeyConfig

logger = logging.getLogger(__name__)


# ── Provider registry (shared by resolver + settings API) ─────────────────────
# key → display label, primary env attr, optional secondary env attr, category
# category "data" = market-data provider; "notification" = push channel.
PROVIDERS: dict[str, dict] = {
    "alphavantage": {"label": "AlphaVantage",            "env": "ALPHAVANTAGE_API_KEY", "secondary_env": None,               "category": "data"},
    "finnhub":      {"label": "Finnhub",                 "env": "FINNHUB_API_KEY",      "secondary_env": None,               "category": "data"},
    "fmp":          {"label": "Financial Modeling Prep", "env": "FMP_API_KEY",          "secondary_env": None,               "category": "data"},
    "fred":         {"label": "FRED",                    "env": "FRED_API_KEY",         "secondary_env": None,               "category": "data"},
    "twelve_data":  {"label": "Twelve Data",             "env": "TWELVE_DATA_API_KEY",  "secondary_env": None,               "category": "data"},
    "alpaca":       {"label": "Alpaca",                  "env": "ALPACA_API_KEY",       "secondary_env": "ALPACA_API_SECRET", "category": "data",
                     "primary_label": "API Key", "secondary_label": "API Secret"},
    "benzinga":     {"label": "Benzinga",                "env": "BENZINGA_API_KEY",     "secondary_env": None,               "category": "data"},
    "tradier":      {"label": "Tradier",                 "env": "TRADIER_API_KEY",      "secondary_env": None,               "category": "data"},
    "polygon":      {"label": "Polygon (Massive)",       "env": "MASSIVE_API_KEY",      "secondary_env": None,               "category": "data"},
    # ── Push notification channels ──
    "ntfy":         {"label": "ntfy",                    "env": "NTFY_TOPIC",           "secondary_env": "NTFY_TOKEN",       "category": "notification",
                     "primary_label": "Topic", "secondary_label": "Token (optional)",
                     "hint": "Any topic name — then subscribe to it in the ntfy phone app."},
    "pushover":     {"label": "Pushover",                "env": "PUSHOVER_TOKEN",       "secondary_env": "PUSHOVER_USER_KEY", "category": "notification",
                     "primary_label": "API Token", "secondary_label": "User Key",
                     "hint": "Create an app at pushover.net/apps/build for the API Token; the User Key is on your Pushover dashboard."},
    "pushover_e2ee": {"label": "Pushover E2E key",       "env": "PUSHOVER_ENCRYPTION_KEY", "secondary_env": None,            "category": "notification",
                     "primary_label": "Encryption Key (64 hex)",
                     "hint": "Optional. In the Pushover app → Settings → Encryption, set a 256-bit key, then paste the same 64-char hex key here to encrypt notifications end-to-end."},
}


# ── Fernet ────────────────────────────────────────────────────────────────────
def _fernet() -> Fernet:
    """Derive a stable Fernet key from SECRET_KEY (32-byte url-safe base64)."""
    digest = hashlib.sha256(settings.SECRET_KEY.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt(value: str) -> bytes:
    return _fernet().encrypt(value.encode("utf-8"))


def decrypt(token: bytes) -> str:
    return _fernet().decrypt(token).decode("utf-8")


# ── Resolution with a small in-process cache ──────────────────────────────────
_CACHE_TTL = 60.0
_cache: dict[str, tuple[float, str, str]] = {}  # provider → (ts, primary, secondary)


def invalidate_cache(provider: str | None = None) -> None:
    if provider is None:
        _cache.clear()
    else:
        _cache.pop(provider, None)


def _env(attr: str | None) -> str:
    return getattr(settings, attr, "") if attr else ""


async def _resolve_pair(provider: str, db: AsyncSession) -> tuple[str, str]:
    """Return (primary, secondary) for a provider, DB override first."""
    meta = PROVIDERS.get(provider)
    if not meta:
        return "", ""

    now = time.monotonic()
    cached = _cache.get(provider)
    if cached and (now - cached[0]) < _CACHE_TTL:
        return cached[1], cached[2]

    primary = _env(meta["env"])
    secondary = _env(meta["secondary_env"])

    row = await db.get(ApiKeyConfig, provider)
    if row is not None:
        if row.encrypted_value:
            try:
                primary = decrypt(row.encrypted_value)
            except InvalidToken:
                logger.warning("api_keys: could not decrypt %s (SECRET_KEY changed?); using env fallback", provider)
        if row.encrypted_secondary:
            try:
                secondary = decrypt(row.encrypted_secondary)
            except InvalidToken:
                logger.warning("api_keys: could not decrypt %s secondary; using env fallback", provider)

    _cache[provider] = (now, primary, secondary)
    return primary, secondary


async def resolve_key(provider: str, db: AsyncSession) -> str:
    """Primary API key for a provider (DB override → env fallback)."""
    primary, _ = await _resolve_pair(provider, db)
    return primary


async def resolve_secondary(provider: str, db: AsyncSession) -> str:
    """Secondary credential (e.g. Alpaca API secret)."""
    _, secondary = await _resolve_pair(provider, db)
    return secondary
