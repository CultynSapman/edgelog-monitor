"""Financial Modeling Prep adapter — financials, transcripts, institutional.

Free tier: 250 req/day. Base https://financialmodelingprep.com/api/v3.
"""
from __future__ import annotations

import re

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.key_resolver import resolve_key
from app.providers._http import get_json

BASE = "https://financialmodelingprep.com/api/v3"


def _yoy(curr, prev):
    if curr is None or prev in (None, 0):
        return None
    try:
        return round((curr - prev) / abs(prev) * 100, 1)
    except (TypeError, ZeroDivisionError):
        return None


async def _financials(key: str, symbol: str, **_) -> list | None:
    data = await get_json(f"{BASE}/income-statement/{symbol.upper()}", params={
        "period": "quarter", "limit": 12, "apikey": key,
    })
    if data is None or not isinstance(data, list) or not data:
        return None
    # data is newest-first; compute YoY against the same quarter a year prior (idx+4)
    out = []
    for i, row in enumerate(data[:8]):
        prior = data[i + 4] if i + 4 < len(data) else None
        eps, rev = row.get("epsdiluted") or row.get("eps"), row.get("revenue")
        out.append({
            "period": f'{row.get("calendarYear", "")} {row.get("period", "")}'.strip(),
            "label": row.get("period") or row.get("date"),
            "eps": eps,
            "revenue": rev,
            "eps_yoy": _yoy(eps, prior.get("epsdiluted") or prior.get("eps")) if prior else None,
            "rev_yoy": _yoy(rev, prior.get("revenue")) if prior else None,
        })
    return out


_SPEAKER_RE = re.compile(r"^([A-Z][A-Za-z .,'-]{2,60}):\s")


def _split_sections(content: str) -> list[dict]:
    """Best-effort split of a transcript blob into speaker sections."""
    if not content:
        return []
    sections, speaker, buf = [], "Transcript", []
    for line in content.split("\n"):
        m = _SPEAKER_RE.match(line.strip())
        if m:
            if buf:
                sections.append({"speaker": speaker, "content": "\n".join(buf).strip()})
            speaker, buf = m.group(1), [line.strip()[m.end():]]
        else:
            buf.append(line)
    if buf:
        sections.append({"speaker": speaker, "content": "\n".join(buf).strip()})
    return sections


async def _transcripts(key: str, symbol: str, **_) -> dict | None:
    data = await get_json(f"{BASE}/earning_call_transcript/{symbol.upper()}", params={"apikey": key})
    # endpoint returns a list: [{quarter, year, date, content}, ...] (newest first)
    if data is None or not isinstance(data, list) or not data:
        return None
    latest = data[0]
    content = latest.get("content", "")
    return {
        "quarter": latest.get("quarter"),
        "year": latest.get("year"),
        "sections": _split_sections(content) or [{"speaker": "Transcript", "content": content}],
    }


async def _institutional(key: str, symbol: str, **_) -> list | None:
    data = await get_json(f"{BASE}/institutional-holder/{symbol.upper()}", params={"apikey": key})
    if data is None or not isinstance(data, list):
        return None
    out = []
    for h in data[:50]:
        prev, curr = h.get("change"), h.get("shares")
        # 'change' is delta in shares since last report
        pct = None
        if curr and prev not in (None,):
            base = curr - prev
            pct = round(prev / base * 100, 1) if base else None
        out.append({
            "name": h.get("holder"),
            "shares": curr,
            "pct_held": None,
            "change_pct": pct,
        })
    return out


_HANDLERS = {
    "financials": _financials,
    "transcripts": _transcripts,
    "institutional": _institutional,
}


async def fetch(data_type: str, *, db: AsyncSession, **kwargs):
    handler = _HANDLERS.get(data_type)
    if handler is None:
        return None
    key = await resolve_key("fmp", db)
    if not key:
        return None
    return await handler(key, **kwargs)
