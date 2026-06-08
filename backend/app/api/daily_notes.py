from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, extract
from pydantic import BaseModel
from typing import Optional, List
from datetime import date
import uuid

from app.core.database import get_db
from app.models.daily_note import DailyNote, MOOD_OPTIONS, MARKET_CONDITIONS
from app.models.trade import Trade

router = APIRouter()


class DailyNoteIn(BaseModel):
    note: Optional[str] = None
    mood: Optional[str] = None
    market_conditions: Optional[str] = None
    goals: Optional[str] = None
    lessons: Optional[str] = None


class DailyNoteOut(BaseModel):
    id: str
    date: date
    note: Optional[str] = None
    mood: Optional[str] = None
    market_conditions: Optional[str] = None
    goals: Optional[str] = None
    lessons: Optional[str] = None
    net_pnl: Optional[float] = None
    trade_count: Optional[int] = None

    class Config:
        from_attributes = True


@router.get("/options")
async def get_options():
    return {"moods": MOOD_OPTIONS, "market_conditions": MARKET_CONDITIONS}


@router.get("/{note_date}", response_model=DailyNoteOut)
async def get_daily_note(note_date: date, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(DailyNote).where(DailyNote.date == note_date))
    note = result.scalar_one_or_none()

    # Fetch that day's P&L summary
    trades_result = await db.execute(
        select(Trade).where(
            extract('year', Trade.entry_time) == note_date.year,
            extract('month', Trade.entry_time) == note_date.month,
            extract('day', Trade.entry_time) == note_date.day,
            Trade.net_pnl.isnot(None)
        )
    )
    trades = trades_result.scalars().all()
    net_pnl = round(sum(t.net_pnl for t in trades), 2) if trades else None

    if not note:
        return DailyNoteOut(
            id=str(uuid.uuid4()),
            date=note_date,
            net_pnl=net_pnl,
            trade_count=len(trades)
        )

    return DailyNoteOut(
        id=str(note.id),
        date=note.date,
        note=note.note,
        mood=note.mood,
        market_conditions=note.market_conditions,
        goals=note.goals,
        lessons=note.lessons,
        net_pnl=net_pnl,
        trade_count=len(trades)
    )


@router.put("/{note_date}", response_model=DailyNoteOut)
async def upsert_daily_note(note_date: date, body: DailyNoteIn, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(DailyNote).where(DailyNote.date == note_date))
    note = result.scalar_one_or_none()

    if note:
        for field, value in body.model_dump(exclude_none=True).items():
            setattr(note, field, value)
    else:
        note = DailyNote(date=note_date, **body.model_dump(exclude_none=True))
        db.add(note)

    await db.flush()
    await db.refresh(note)
    return DailyNoteOut(id=str(note.id), date=note.date, note=note.note,
                        mood=note.mood, market_conditions=note.market_conditions,
                        goals=note.goals, lessons=note.lessons)


@router.get("/", response_model=List[DailyNoteOut])
async def list_daily_notes(year: int, month: int, db: AsyncSession = Depends(get_db)):
    """Return all days in a month with P&L data for the calendar heatmap."""
    # Get all trades for the month
    trades_result = await db.execute(
        select(Trade).where(
            extract('year', Trade.entry_time) == year,
            extract('month', Trade.entry_time) == month,
            Trade.net_pnl.isnot(None)
        )
    )
    trades = trades_result.scalars().all()

    # Group by day
    by_day: dict = {}
    for t in trades:
        d = t.entry_time.date()
        if d not in by_day:
            by_day[d] = {"pnl": 0.0, "count": 0}
        by_day[d]["pnl"] += t.net_pnl
        by_day[d]["count"] += 1

    # Get existing notes
    notes_result = await db.execute(
        select(DailyNote).where(
            extract('year', DailyNote.date) == year,
            extract('month', DailyNote.date) == month,
        )
    )
    notes = {n.date: n for n in notes_result.scalars().all()}

    # Merge
    all_days = sorted(set(list(by_day.keys()) + list(notes.keys())))
    out = []
    for d in all_days:
        n = notes.get(d)
        pnl_info = by_day.get(d, {})
        out.append(DailyNoteOut(
            id=str(n.id) if n else str(uuid.uuid4()),
            date=d,
            note=n.note if n else None,
            mood=n.mood if n else None,
            market_conditions=n.market_conditions if n else None,
            goals=n.goals if n else None,
            lessons=n.lessons if n else None,
            net_pnl=round(pnl_info.get("pnl", 0), 2) if pnl_info else None,
            trade_count=pnl_info.get("count", 0),
        ))

    return out
