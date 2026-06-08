"""Shared bearer-token guard for the always-on monitor's API surface.

When ``ALERTS_API_TOKEN`` is set (the monitor box), alert + settings endpoints require
``Authorization: Bearer <token>``. When it's empty (the computer / standalone), it's a
no-op so the local app keeps working without auth.
"""
from __future__ import annotations

from fastapi import Header, HTTPException

from app.core.config import settings


async def require_token(authorization: str | None = Header(default=None)) -> None:
    tok = settings.ALERTS_API_TOKEN
    if tok and authorization != f"Bearer {tok}":
        raise HTTPException(status_code=401, detail="Invalid or missing API token")
