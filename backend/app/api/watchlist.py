from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select
from sqlalchemy import delete, func
from pydantic import BaseModel, ConfigDict
from typing import List, Optional
from datetime import date
from uuid import UUID
import io
import pandas as pd

from app.core.database import get_db
from app.models.watchlist import Watchlist, WatchlistItem

router = APIRouter()


# ── Schemas ───────────────────────────────────────────────────────────────────

class WatchlistItemCreate(BaseModel):
    target_date: str  # YYYY-MM-DD
    symbol: str
    setup_type: str = ""
    notes: str = ""


class WatchlistItemUpdate(BaseModel):
    setup_type: Optional[str] = None
    notes: Optional[str] = None


class WatchlistItemResponse(BaseModel):
    id: UUID
    target_date: Optional[date]
    symbol: str
    setup_type: Optional[str]
    notes: Optional[str]
    created_at: str
    watchlist_id: Optional[UUID] = None

    model_config = ConfigDict(from_attributes=True)


class WatchlistCreate(BaseModel):
    name: str
    color: Optional[str] = None


class WatchlistUpdate(BaseModel):
    name: Optional[str] = None
    position: Optional[int] = None
    color: Optional[str] = None
    live: Optional[bool] = None


class ListItemCreate(BaseModel):
    symbol: str
    setup_type: str = ""
    notes: str = ""


def _item_out(i: WatchlistItem) -> dict:
    return {
        "id": i.id,
        "target_date": i.target_date,
        "symbol": i.symbol,
        "setup_type": i.setup_type,
        "notes": i.notes,
        "created_at": i.created_at.isoformat() if i.created_at else None,
        "watchlist_id": i.watchlist_id,
    }


async def _get_daily(db: AsyncSession) -> Watchlist:
    """Fetch (or lazily create) the singleton daily watchlist."""
    result = await db.execute(select(Watchlist).where(Watchlist.kind == "daily"))
    daily = result.scalar_one_or_none()
    if not daily:
        daily = Watchlist(name="Daily", kind="daily", position=0)
        db.add(daily)
        await db.flush()
    return daily


# ── Named lists ─────────────────────────────────────────────────────────────--

@router.get("/lists")
async def get_lists(db: AsyncSession = Depends(get_db)):
    """All watchlists (daily first, then static by position) with item counts."""
    await _get_daily(db)  # ensure the daily list always exists
    lists = (await db.execute(select(Watchlist))).scalars().all()
    counts = {
        wid: c for wid, c in (
            await db.execute(
                select(WatchlistItem.watchlist_id, func.count())
                .group_by(WatchlistItem.watchlist_id)
            )
        ).all()
    }
    lists.sort(key=lambda w: (0 if w.kind == "daily" else 1, w.position, w.name))
    return [
        {
            "id": w.id, "name": w.name, "kind": w.kind,
            "position": w.position, "color": w.color,
            "live": bool(w.live),
            "item_count": counts.get(w.id, 0),
        }
        for w in lists
    ]


@router.get("/live-status")
async def live_status():
    """Background warm-set status: how many symbols are streaming + the cap, for the UI."""
    from app.services.warm_set import warm_set
    return warm_set.status()


@router.post("/lists")
async def create_list(data: WatchlistCreate, db: AsyncSession = Depends(get_db)):
    maxpos = (await db.execute(select(func.max(Watchlist.position)))).scalar() or 0
    wl = Watchlist(
        name=(data.name or "").strip() or "Untitled",
        kind="static", color=data.color, position=maxpos + 1,
    )
    db.add(wl)
    await db.flush()
    await db.refresh(wl)
    return {"id": wl.id, "name": wl.name, "kind": wl.kind,
            "position": wl.position, "color": wl.color,
            "live": bool(wl.live), "item_count": 0}


@router.post("/lists/import/xlsx")
async def import_xlsx(file: UploadFile = File(...), db: AsyncSession = Depends(get_db)):
    """Create static watchlists from an xlsx file — one list per sheet."""
    content = await file.read()
    try:
        sheets = pd.read_excel(io.BytesIO(content), sheet_name=None, header=4)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not parse file: {e}")

    maxpos = (await db.execute(select(func.max(Watchlist.position)))).scalar() or 0
    created = []

    for sheet_name, df in sheets.items():
        if "Ticker" not in df.columns:
            continue
        tickers = (
            df["Ticker"].dropna().astype(str)
            .str.strip().str.upper()
            .loc[lambda s: s.str.match(r'^[A-Z]{1,10}$')]
            .unique().tolist()
        )
        if not tickers:
            continue

        maxpos += 1
        wl = Watchlist(name=sheet_name, kind="static", position=maxpos)
        db.add(wl)
        await db.flush()

        for symbol in tickers:
            db.add(WatchlistItem(watchlist_id=wl.id, symbol=symbol))
        await db.flush()

        created.append({"id": str(wl.id), "name": wl.name, "item_count": len(tickers)})

    if not created:
        raise HTTPException(status_code=422, detail="No valid Ticker columns found in any sheet")

    return {"created": created}


@router.patch("/lists/{list_id}")
async def update_list(list_id: UUID, data: WatchlistUpdate, db: AsyncSession = Depends(get_db)):
    wl = (await db.execute(select(Watchlist).where(Watchlist.id == list_id))).scalar_one_or_none()
    if not wl:
        raise HTTPException(status_code=404, detail="Watchlist not found")
    if data.name is not None:
        wl.name = data.name
    if data.position is not None:
        wl.position = data.position
    if data.color is not None:
        wl.color = data.color
    if data.live is not None:
        wl.live = data.live
        await db.commit()                      # make the change visible to warm_set's own session
        from app.services.warm_set import warm_set
        await warm_set.reconcile()             # apply/withdraw the warm set immediately
    return {"status": "ok"}


@router.delete("/lists/{list_id}")
async def delete_list(list_id: UUID, db: AsyncSession = Depends(get_db)):
    wl = (await db.execute(select(Watchlist).where(Watchlist.id == list_id))).scalar_one_or_none()
    if not wl:
        return {"status": "ok"}
    if wl.kind == "daily":
        raise HTTPException(status_code=400, detail="The daily watchlist cannot be deleted")
    # FK cascade isn't enforced on the pre-existing table, so remove items explicitly.
    await db.execute(delete(WatchlistItem).where(WatchlistItem.watchlist_id == list_id))
    await db.delete(wl)
    return {"status": "ok"}


@router.get("/lists/{list_id}/items", response_model=List[WatchlistItemResponse])
async def get_list_items(list_id: UUID, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(WatchlistItem)
        .where(WatchlistItem.watchlist_id == list_id, WatchlistItem.target_date.is_(None))
        .order_by(WatchlistItem.created_at)
    )
    return [_item_out(i) for i in result.scalars().all()]


@router.post("/lists/{list_id}/items", response_model=WatchlistItemResponse)
async def add_list_item(list_id: UUID, item_in: ListItemCreate, db: AsyncSession = Depends(get_db)):
    wl = (await db.execute(select(Watchlist).where(Watchlist.id == list_id))).scalar_one_or_none()
    if not wl:
        raise HTTPException(status_code=404, detail="Watchlist not found")
    item = WatchlistItem(
        watchlist_id=list_id,
        target_date=None,
        symbol=item_in.symbol.upper(),
        setup_type=item_in.setup_type,
        notes=item_in.notes,
    )
    db.add(item)
    await db.flush()
    await db.refresh(item)
    return _item_out(item)


# ── Daily watchlist (date-bucketed) ───────────────────────────────────────────

@router.get("", response_model=List[WatchlistItemResponse])
async def get_watchlist(date: date = Query(...), db: AsyncSession = Depends(get_db)):
    """Get all daily watchlist items for a specific date."""
    result = await db.execute(
        select(WatchlistItem)
        .where(WatchlistItem.target_date == date)
        .order_by(WatchlistItem.created_at)
    )
    return [_item_out(i) for i in result.scalars().all()]


@router.post("", response_model=WatchlistItemResponse)
async def add_watchlist_item(item_in: WatchlistItemCreate, db: AsyncSession = Depends(get_db)):
    """Add a ticker to the daily (date-bucketed) watchlist."""
    try:
        dt = date.fromisoformat(item_in.target_date)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format, expected YYYY-MM-DD")

    daily = await _get_daily(db)
    item = WatchlistItem(
        watchlist_id=daily.id,
        target_date=dt,
        symbol=item_in.symbol.upper(),
        setup_type=item_in.setup_type,
        notes=item_in.notes,
    )
    db.add(item)
    await db.flush()
    await db.refresh(item)
    return _item_out(item)


@router.patch("/{item_id}")
async def update_watchlist_item(item_id: UUID, update_data: WatchlistItemUpdate, db: AsyncSession = Depends(get_db)):
    """Update notes or setup type for a watchlist item."""
    item = (await db.execute(select(WatchlistItem).where(WatchlistItem.id == item_id))).scalar_one_or_none()
    if not item:
        raise HTTPException(status_code=404, detail="Watchlist item not found")
    if update_data.setup_type is not None:
        item.setup_type = update_data.setup_type
    if update_data.notes is not None:
        item.notes = update_data.notes
    return {"status": "ok"}


@router.delete("/{item_id}")
async def delete_watchlist_item(item_id: UUID, db: AsyncSession = Depends(get_db)):
    """Remove an item from any watchlist."""
    item = (await db.execute(select(WatchlistItem).where(WatchlistItem.id == item_id))).scalar_one_or_none()
    if item:
        await db.delete(item)
    return {"status": "ok"}
