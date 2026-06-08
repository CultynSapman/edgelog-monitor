from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc
from pydantic import BaseModel
from typing import Optional, List
from uuid import UUID

from app.core.database import get_db
from app.models.trade import Trade

router = APIRouter()


class JournalUpdate(BaseModel):
    notes: Optional[str] = None
    emotion_tag: Optional[str] = None
    setup_type: Optional[str] = None
    tags: Optional[List[str]] = None
    rating: Optional[int] = None


EMOTION_TAGS = ["disciplined", "fomo", "revenge", "overconfident", "hesitant", "bored", "anxious"]
SETUP_TYPES  = ["breakout", "breakdown", "fade", "earnings", "gap_fill", "trend_follow", "mean_revert", "news", "other"]


@router.get("/options")
async def get_journal_options():
    """Return valid emotion tags and setup types for the UI dropdowns."""
    return {"emotion_tags": EMOTION_TAGS, "setup_types": SETUP_TYPES}


@router.patch("/{trade_id}")
async def update_journal(trade_id: UUID, update: JournalUpdate, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")
    for field, value in update.model_dump(exclude_none=True).items():
        setattr(trade, field, value)
    await db.flush()
    await db.refresh(trade)
    return {"id": str(trade.id), "notes": trade.notes, "emotion_tag": trade.emotion_tag,
            "setup_type": trade.setup_type, "tags": trade.tags, "rating": trade.rating}


@router.get("/recent-notes")
async def recent_notes(limit: int = 10, db: AsyncSession = Depends(get_db)):
    """Return trades that have notes, for the journal feed."""
    result = await db.execute(
        select(Trade)
        .where(Trade.notes.isnot(None), Trade.notes != "")
        .order_by(desc(Trade.entry_time))
        .limit(limit)
    )
    trades = result.scalars().all()
    return [
        {
            "id": str(t.id), "symbol": t.symbol, "date": t.entry_time.date().isoformat(),
            "notes": t.notes, "net_pnl": t.net_pnl, "emotion_tag": t.emotion_tag,
            "setup_type": t.setup_type, "rating": t.rating,
        }
        for t in trades
    ]
