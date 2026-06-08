from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, desc
from typing import Optional, List
import pandas as pd
import io
from uuid import UUID

from app.core.database import get_db
from app.models.trade import Trade, AssetType, Side
from app.schemas.trade import TradeCreate, TradeUpdate, TradeOut, TradeListResponse
from app.services.pnl import calculate_pnl

router = APIRouter()


@router.get("/", response_model=TradeListResponse)
async def list_trades(
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    asset_type: Optional[AssetType] = None,
    symbol: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    query = select(Trade).order_by(desc(Trade.entry_time))
    if asset_type:
        query = query.where(Trade.asset_type == asset_type)
    if symbol:
        query = query.where(Trade.symbol.ilike(f"%{symbol}%"))

    total_result = await db.execute(select(func.count()).select_from(query.subquery()))
    total = total_result.scalar()

    query = query.offset((page - 1) * page_size).limit(page_size)
    result = await db.execute(query)
    trades = result.scalars().all()

    return TradeListResponse(trades=trades, total=total, page=page, page_size=page_size)


@router.post("/", response_model=TradeOut, status_code=201)
async def create_trade(trade_in: TradeCreate, db: AsyncSession = Depends(get_db)):
    pnl = calculate_pnl(trade_in)
    trade = Trade(**trade_in.model_dump(), **pnl)
    db.add(trade)
    await db.flush()
    await db.refresh(trade)
    return trade


@router.get("/{trade_id}", response_model=TradeOut)
async def get_trade(trade_id: UUID, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")
    return trade


@router.patch("/{trade_id}", response_model=TradeOut)
async def update_trade(trade_id: UUID, update: TradeUpdate, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")
    for field, value in update.model_dump(exclude_none=True).items():
        setattr(trade, field, value)
    await db.flush()
    await db.refresh(trade)
    return trade


@router.delete("/{trade_id}", status_code=204)
async def delete_trade(trade_id: UUID, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")
    await db.delete(trade)


@router.post("/import/csv", status_code=201)
async def import_csv(
    file: UploadFile = File(...),
    broker: str = Query("generic", description="Import format: generic"),
    db: AsyncSession = Depends(get_db),
):
    """
    Import trades from a CSV or Excel (.xlsx/.xls) file (generic format).
    """
    content = await file.read()
    filename = (file.filename or "").lower()
    try:
        if filename.endswith((".xlsx", ".xls")):
            df = pd.read_excel(io.BytesIO(content), engine="openpyxl")
        else:
            df = pd.read_csv(io.BytesIO(content))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not parse file: {e}")

    df.columns = [c.strip().lower().replace(" ", "_") for c in df.columns]

    df = _normalize_generic_csv(df)

    imported, skipped = 0, 0
    for _, row in df.iterrows():
        try:
            trade_in = TradeCreate(**row.to_dict(), import_source=broker)
            pnl = calculate_pnl(trade_in)
            trade = Trade(**trade_in.model_dump(), **pnl)
            db.add(trade)
            imported += 1
        except Exception:
            skipped += 1

    await db.flush()
    return {"imported": imported, "skipped": skipped}


def _normalize_generic_csv(df: pd.DataFrame) -> pd.DataFrame:
    """
    Accepts either raw DB column names or the trade-table display column names
    (Date, Symbol, Type, Side, Qty, Entry, Exit, P&L, Setup, Note).
    Column headers are already lower-cased + underscored by the caller.
    """
    # Map trade-table display names → DB field names
    col_map = {
        "date":  "entry_time",
        "type":  "asset_type",
        "qty":   "quantity",
        "entry": "entry_price",
        "exit":  "exit_price",
        "setup": "setup_type",
        "note":  "notes",
    }
    df = df.rename(columns={k: v for k, v in col_map.items() if k in df.columns})

    # Drop computed columns that will be recalculated from prices
    for drop_col in ("p&l", "pnl", "p_l", "realized_pnl", "running_pnl"):
        if drop_col in df.columns:
            df = df.drop(columns=[drop_col])

    # Normalise side: buy→long, sell→short
    if "side" in df.columns:
        df["side"] = (
            df["side"]
            .astype(str)
            .str.strip()
            .str.lower()
            .map({"buy": "long", "long": "long", "sell": "short", "short": "short"})
            .fillna("long")
        )

    # Strip currency formatting ($, commas, leading +) from numeric price/qty columns
    for col in ("entry_price", "exit_price", "quantity"):
        if col in df.columns:
            df[col] = (
                df[col]
                .astype(str)
                .str.replace(r"[$,+\s]", "", regex=True)
                .replace("nan", None)
                .replace("", None)
            )

    return df
