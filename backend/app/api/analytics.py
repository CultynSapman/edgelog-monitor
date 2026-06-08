from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, extract
from typing import Optional
from datetime import datetime, timedelta

from app.core.database import get_db
from app.models.trade import Trade

router = APIRouter()


@router.get("/summary")
async def get_summary(
    start: Optional[datetime] = None,
    end: Optional[datetime] = None,
    db: AsyncSession = Depends(get_db),
):
    """Overall performance summary."""
    query = select(Trade).where(Trade.net_pnl.isnot(None))
    if start:
        query = query.where(Trade.entry_time >= start)
    if end:
        query = query.where(Trade.entry_time <= end)

    result = await db.execute(query)
    trades = result.scalars().all()

    if not trades:
        return {"total_trades": 0, "net_pnl": 0, "win_rate": 0, "avg_win": 0, "avg_loss": 0, "profit_factor": 0}

    winners = [t for t in trades if t.net_pnl > 0]
    losers  = [t for t in trades if t.net_pnl <= 0]

    total_wins  = sum(t.net_pnl for t in winners)
    total_losses = abs(sum(t.net_pnl for t in losers))
    profit_factor = round(total_wins / total_losses, 2) if total_losses else 0

    return {
        "total_trades": len(trades),
        "net_pnl": round(sum(t.net_pnl for t in trades), 2),
        "win_rate": round(len(winners) / len(trades) * 100, 1),
        "avg_win": round(total_wins / len(winners), 2) if winners else 0,
        "avg_loss": round(-total_losses / len(losers), 2) if losers else 0,
        "profit_factor": profit_factor,
        "total_winners": len(winners),
        "total_losers": len(losers),
    }


@router.get("/pnl-over-time")
async def pnl_over_time(
    start: Optional[datetime] = None,
    end: Optional[datetime] = None,
    db: AsyncSession = Depends(get_db),
):
    """Cumulative P&L time series for the chart."""
    query = select(Trade).where(Trade.net_pnl.isnot(None)).order_by(Trade.entry_time)
    if start:
        query = query.where(Trade.entry_time >= start)
    if end:
        query = query.where(Trade.entry_time <= end)

    result = await db.execute(query)
    trades = result.scalars().all()

    cumulative = 0.0
    series = []
    for t in trades:
        cumulative += t.net_pnl
        series.append({
            "date": t.entry_time.isoformat(),
            "pnl": round(t.net_pnl, 2),
            "cumulative": round(cumulative, 2),
            "symbol": t.symbol,
        })

    return {"series": series}


@router.get("/by-hour")
async def pnl_by_hour(db: AsyncSession = Depends(get_db)):
    """P&L aggregated by hour of day (EST)."""
    result = await db.execute(
        select(
            extract("hour", Trade.entry_time).label("hour"),
            func.sum(Trade.net_pnl).label("total_pnl"),
            func.count(Trade.id).label("trade_count"),
        )
        .where(Trade.net_pnl.isnot(None))
        .group_by("hour")
        .order_by("hour")
    )
    rows = result.fetchall()
    return {"by_hour": [{"hour": int(r.hour), "pnl": round(r.total_pnl, 2), "count": r.trade_count} for r in rows]}


@router.get("/by-day-of-week")
async def pnl_by_day(db: AsyncSession = Depends(get_db)):
    """P&L aggregated by day of week."""
    result = await db.execute(
        select(
            extract("dow", Trade.entry_time).label("dow"),
            func.sum(Trade.net_pnl).label("total_pnl"),
            func.count(Trade.id).label("trade_count"),
        )
        .where(Trade.net_pnl.isnot(None))
        .group_by("dow")
        .order_by("dow")
    )
    days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    rows = result.fetchall()
    return {"by_day": [{"day": days[int(r.dow)], "pnl": round(r.total_pnl, 2), "count": r.trade_count} for r in rows]}


@router.get("/by-setup")
async def pnl_by_setup(db: AsyncSession = Depends(get_db)):
    """P&L grouped by setup type."""
    result = await db.execute(
        select(
            Trade.setup_type,
            func.sum(Trade.net_pnl).label("total_pnl"),
            func.count(Trade.id).label("trade_count"),
            func.avg(Trade.net_pnl).label("avg_pnl"),
        )
        .where(Trade.net_pnl.isnot(None), Trade.setup_type.isnot(None))
        .group_by(Trade.setup_type)
        .order_by(func.sum(Trade.net_pnl).desc())
    )
    rows = result.fetchall()
    return {
        "by_setup": [
            {"setup": r.setup_type, "pnl": round(r.total_pnl, 2), "count": r.trade_count, "avg": round(r.avg_pnl, 2)}
            for r in rows
        ]
    }


@router.get("/by-emotion")
async def pnl_by_emotion(db: AsyncSession = Depends(get_db)):
    """P&L grouped by emotion tag — spot revenge trading, FOMO, etc."""
    result = await db.execute(
        select(
            Trade.emotion_tag,
            func.sum(Trade.net_pnl).label("total_pnl"),
            func.count(Trade.id).label("trade_count"),
        )
        .where(Trade.net_pnl.isnot(None), Trade.emotion_tag.isnot(None))
        .group_by(Trade.emotion_tag)
        .order_by(func.sum(Trade.net_pnl))
    )
    rows = result.fetchall()
    return {"by_emotion": [{"emotion": r.emotion_tag, "pnl": round(r.total_pnl, 2), "count": r.trade_count} for r in rows]}
