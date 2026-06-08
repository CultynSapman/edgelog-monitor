"""FRED (Federal Reserve) adapter — economic series. Unlimited free tier.

Base https://api.stlouisfed.org/fred/series/observations.
"""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://api.stlouisfed.org/fred/series/observations"

# shorthand → (FRED series id, display unit)
SERIES: dict[str, tuple[str, str]] = {
    "fedfunds":        ("FEDFUNDS",  "%"),
    "cpi":             ("CPIAUCSL",  "index"),
    "gdp":             ("GDP",       "$B"),
    "10y_yield":       ("DGS10",     "%"),
    "dgs10":           ("DGS10",     "%"),
    "unemployment":    ("UNRATE",    "%"),
    "unrate":          ("UNRATE",    "%"),
    "nonfarm_payroll": ("PAYEMS",    "K jobs"),
    "payems":          ("PAYEMS",    "K jobs"),
    "yield_curve":     ("T10Y2Y",    "%"),
}


async def _economic(key: str, indicator: str, limit: int = 24, **_) -> dict | None:
    series_id, unit = SERIES.get(indicator.lower(), (indicator.upper(), ""))
    data = await get_json(BASE, params={
        "series_id": series_id,
        "api_key": key,
        "file_type": "json",
        "sort_order": "desc",
        "limit": limit,
    })
    if data is None or not isinstance(data, dict):
        return None
    obs = data.get("observations")
    if not obs:
        return None
    points = []
    for o in reversed(obs):  # back to ascending
        val = o.get("value")
        if val in (None, "", "."):
            continue
        try:
            points.append({"date": o.get("date"), "value": float(val)})
        except ValueError:
            continue
    if not points:
        return None
    return {"indicator": indicator.lower(), "series_id": series_id, "unit": unit, "data": points}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    if data_type != "economic":
        return None
    key = await resolve_key("fred", db)
    if not key:
        return None
    return await _economic(key, **kwargs)
