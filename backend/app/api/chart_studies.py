import logging
import os
import uuid
import aiofiles
import httpx
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, delete
from sqlalchemy.dialects.postgresql import insert as pg_insert
from pydantic import BaseModel
from typing import Optional, List
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo
from uuid import UUID

ET = ZoneInfo("America/New_York")

from app.core.config import settings
from app.core.database import get_db
from app.models.chart_study import ChartStudy, STUDY_SETUP_TYPES, STUDY_TIMEFRAMES
from app.models.user_setup_type import UserSetupType
from app.models.candle import CandleCache
from app.services.tick_aggregator import aggregate_raindrops

logger = logging.getLogger(__name__)

TICK_FREQUENCIES = {"1sec", "5sec", "10sec", "30sec"}


async def _fetch_ticks(symbol: str, start_dt: datetime, end_dt: datetime) -> list[dict]:
    """Fetch raw ticks from data-service. Returns [] on failure."""
    logger.info("Fetching ticks for %s from %s to %s", symbol, start_dt, end_dt)
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.get(
                f"{settings.DATA_SERVICE_URL}/ticks",
                params={"symbol": symbol, "start": start_dt.isoformat(), "end": end_dt.isoformat()},
            )
        if resp.status_code == 200:
            data = resp.json()
            ticks = data.get("ticks", [])
            logger.info("Fetched %d ticks for %s (source: %s)", len(ticks), symbol, data.get("source"))
            return ticks
        
        err_msg = resp.json().get("error", resp.text) if resp.status_code != 200 else "Unknown error"
        logger.warning("Data service ticks %s: HTTP %s - %s", symbol, resp.status_code, err_msg)
        raise HTTPException(
            status_code=resp.status_code,
            detail=f"Data service Error: {err_msg}"
        )
    except httpx.RequestError as exc:
        logger.error("Data service unreachable (ticks) for %s: %s", symbol, exc)
        raise HTTPException(
            status_code=503,
            detail=f"Data service is unreachable at {settings.DATA_SERVICE_URL}. Ensure the 'data-service' container is running."
        )
    except Exception as exc:
        if isinstance(exc, HTTPException): raise exc
        logger.error("Unexpected error fetching ticks for %s: %s", symbol, exc)
        return []


async def _fetch_candles_ds(symbol: str, start_dt: datetime, end_dt: datetime, frequency: str) -> list[dict]:
    """Fetch OHLCV candles from data-service. Returns [] on failure."""
    logger.info("Fetching %s candles for %s from %s to %s", frequency, symbol, start_dt, end_dt)
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.get(
                f"{settings.DATA_SERVICE_URL}/candles",
                params={"symbol": symbol, "start": start_dt.isoformat(), "end": end_dt.isoformat(), "frequency": frequency},
            )
        if resp.status_code == 200:
            data = resp.json()
            candles = data.get("candles", [])
            logger.info("Fetched %d %s candles for %s (source: %s)", len(candles), frequency, symbol, data.get("source"))
            return candles
            
        err_msg = resp.json().get("error", resp.text) if resp.status_code != 200 else "Unknown error"
        logger.warning("Data service candles %s: HTTP %s - %s", symbol, resp.status_code, err_msg)
        raise HTTPException(
            status_code=resp.status_code,
            detail=f"Data service Error: {err_msg}"
        )
    except httpx.RequestError as exc:
        logger.error("Data service unreachable (candles) for %s: %s", symbol, exc)
        raise HTTPException(
            status_code=503,
            detail=f"Data service is unreachable at {settings.DATA_SERVICE_URL}. Ensure the 'data-service' container is running."
        )
    except Exception as exc:
        if isinstance(exc, HTTPException): raise exc
        logger.error("Unexpected error fetching candles for %s: %s", symbol, exc)
        return []

router = APIRouter()

UPLOAD_DIR = "/app/uploads/studies"
ALLOWED_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp"}


class ChartStudyIn(BaseModel):
    symbol: str
    study_date: datetime
    timeframe: Optional[str] = None
    setup_type: Optional[str] = None
    notes: Optional[str] = None
    what_to_watch: Optional[str] = None
    outcome: Optional[str] = None
    tags: Optional[List[str]] = []
    rating: Optional[str] = None
    annotations: Optional[List[dict]] = []
    context_days: Optional[int] = None


class ChartStudyUpdate(BaseModel):
    symbol: Optional[str] = None
    study_date: Optional[datetime] = None
    timeframe: Optional[str] = None
    setup_type: Optional[str] = None
    notes: Optional[str] = None
    what_to_watch: Optional[str] = None
    outcome: Optional[str] = None
    tags: Optional[List[str]] = None
    rating: Optional[str] = None
    annotations: Optional[List[dict]] = None
    context_days: Optional[int] = None


class ChartStudyOut(BaseModel):
    id: str
    created_at: datetime
    symbol: str
    study_date: datetime
    timeframe: Optional[str] = None
    setup_type: Optional[str] = None
    notes: Optional[str] = None
    what_to_watch: Optional[str] = None
    outcome: Optional[str] = None
    tags: Optional[List[str]] = []
    screenshots: Optional[List[str]] = []
    annotations: Optional[List[dict]] = []
    rating: Optional[str] = None
    context_days: Optional[int] = None

    class Config:
        from_attributes = True


@router.get("/options")
async def get_options(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(UserSetupType).order_by(UserSetupType.name))
    custom = [r.name for r in result.scalars().all()]
    all_types = STUDY_SETUP_TYPES + [t for t in custom if t not in STUDY_SETUP_TYPES]
    return {"setup_types": all_types, "custom_setup_types": custom, "timeframes": STUDY_TIMEFRAMES, "ratings": ["A", "B", "C"]}


@router.get("/setup-types")
async def list_custom_setup_types(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(UserSetupType).order_by(UserSetupType.name))
    return [{"id": str(r.id), "name": r.name} for r in result.scalars().all()]


@router.post("/setup-types", status_code=201)
async def create_custom_setup_type(body: dict, db: AsyncSession = Depends(get_db)):
    name = (body.get("name") or "").strip().lower().replace(" ", "_")
    if not name:
        from fastapi import HTTPException
        raise HTTPException(status_code=400, detail="name is required")
    # Check for duplicate
    existing = await db.execute(select(UserSetupType).where(UserSetupType.name == name))
    if existing.scalar_one_or_none():
        return {"name": name, "already_exists": True}
    entry = UserSetupType(name=name)
    db.add(entry)
    await db.flush()
    return {"id": str(entry.id), "name": entry.name}


@router.delete("/setup-types/{name}", status_code=204)
async def delete_custom_setup_type(name: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(UserSetupType).where(UserSetupType.name == name))
    entry = result.scalar_one_or_none()
    if entry:
        await db.delete(entry)


@router.get("/", response_model=List[ChartStudyOut])
async def list_studies(
    symbol: Optional[str] = None,
    setup_type: Optional[str] = None,
    rating: Optional[str] = None,
    limit: int = Query(50, le=200),
    db: AsyncSession = Depends(get_db),
):
    query = select(ChartStudy).order_by(desc(ChartStudy.study_date))
    if symbol:
        query = query.where(ChartStudy.symbol.ilike(f"%{symbol}%"))
    if setup_type:
        query = query.where(ChartStudy.setup_type == setup_type)
    if rating:
        query = query.where(ChartStudy.rating == rating)
    query = query.limit(limit)
    result = await db.execute(query)
    studies = result.scalars().all()
    return [ChartStudyOut(
        id=str(s.id), created_at=s.created_at, symbol=s.symbol,
        study_date=s.study_date, timeframe=s.timeframe, setup_type=s.setup_type,
        notes=s.notes, what_to_watch=s.what_to_watch, outcome=s.outcome,
        tags=s.tags or [], screenshots=s.screenshots or [], annotations=s.annotations or [], rating=s.rating,
        context_days=s.context_days
    ) for s in studies]


@router.post("/", response_model=ChartStudyOut, status_code=201)
async def create_study(body: ChartStudyIn, db: AsyncSession = Depends(get_db)):
    study = ChartStudy(**body.model_dump())
    db.add(study)
    await db.flush()
    await db.refresh(study)
    return ChartStudyOut(
        id=str(study.id), created_at=study.created_at, symbol=study.symbol,
        study_date=study.study_date, timeframe=study.timeframe, setup_type=study.setup_type,
        notes=study.notes, what_to_watch=study.what_to_watch, outcome=study.outcome,
        tags=study.tags or [], screenshots=study.screenshots or [], annotations=study.annotations or [], rating=study.rating,
        context_days=study.context_days
    )


@router.get("/{study_id}", response_model=ChartStudyOut)
async def get_study(study_id: UUID, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(ChartStudy).where(ChartStudy.id == study_id))
    study = result.scalar_one_or_none()
    if not study:
        raise HTTPException(status_code=404, detail="Study not found")
    return ChartStudyOut(
        id=str(study.id), created_at=study.created_at, symbol=study.symbol,
        study_date=study.study_date, timeframe=study.timeframe, setup_type=study.setup_type,
        notes=study.notes, what_to_watch=study.what_to_watch, outcome=study.outcome,
        tags=study.tags or [], screenshots=study.screenshots or [], annotations=study.annotations or [], rating=study.rating,
        context_days=study.context_days
    )


@router.patch("/{study_id}", response_model=ChartStudyOut)
async def update_study(study_id: UUID, body: ChartStudyUpdate, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(ChartStudy).where(ChartStudy.id == study_id))
    study = result.scalar_one_or_none()
    if not study:
        raise HTTPException(status_code=404, detail="Study not found")
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(study, field, value)
    await db.flush()
    await db.refresh(study)
    return ChartStudyOut(
        id=str(study.id), created_at=study.created_at, symbol=study.symbol,
        study_date=study.study_date, timeframe=study.timeframe, setup_type=study.setup_type,
        notes=study.notes, what_to_watch=study.what_to_watch, outcome=study.outcome,
        tags=study.tags or [], screenshots=study.screenshots or [], annotations=study.annotations or [], rating=study.rating,
        context_days=study.context_days
    )


@router.delete("/{study_id}", status_code=204)
async def delete_study(study_id: UUID, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(ChartStudy).where(ChartStudy.id == study_id))
    study = result.scalar_one_or_none()
    if not study:
        raise HTTPException(status_code=404, detail="Study not found")
    await db.delete(study)


@router.post("/{study_id}/screenshots")
async def upload_study_screenshot(
    study_id: UUID,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(ChartStudy).where(ChartStudy.id == study_id))
    study = result.scalar_one_or_none()
    if not study:
        raise HTTPException(status_code=404, detail="Study not found")
    if file.content_type not in ALLOWED_TYPES:
        raise HTTPException(status_code=400, detail="File type not allowed")

    content = await file.read()
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large (max 10MB)")

    study_dir = os.path.join(UPLOAD_DIR, str(study_id))
    os.makedirs(study_dir, exist_ok=True)
    ext = file.filename.rsplit(".", 1)[-1] if "." in file.filename else "jpg"
    filename = f"{uuid.uuid4()}.{ext}"
    filepath = os.path.join(study_dir, filename)

    async with aiofiles.open(filepath, "wb") as f:
        await f.write(content)

    rel_path = f"{study_id}/{filename}"
    screenshots = study.screenshots or []
    screenshots.append(rel_path)
    study.screenshots = screenshots
    await db.flush()
    return {"path": rel_path, "screenshots": screenshots}


@router.delete("/{study_id}/screenshots/{filename}")
async def delete_study_screenshot(study_id: UUID, filename: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(ChartStudy).where(ChartStudy.id == study_id))
    study = result.scalar_one_or_none()
    if not study:
        raise HTTPException(status_code=404, detail="Study not found")
    rel_path = f"{study_id}/{filename}"
    filepath = os.path.join(UPLOAD_DIR, rel_path)
    if os.path.exists(filepath):
        os.remove(filepath)
    study.screenshots = [s for s in (study.screenshots or []) if s != rel_path]
    await db.flush()
    return {"screenshots": study.screenshots}


@router.get("/{study_id}/raindrops")
async def get_study_raindrops(
    study_id: UUID,
    bucket_seconds: int = Query(30, ge=5, le=300),
    db: AsyncSession = Depends(get_db),
):
    """
    Raindrop chart data for a chart study's symbol/date.
    Fetches the full trading day's tick data from the data-service and aggregates it.
    Requires Dukascopy coverage (~608 US stocks/ETFs) or a Massive paid plan.
    """
    result = await db.execute(select(ChartStudy).where(ChartStudy.id == study_id))
    study = result.scalar_one_or_none()
    if not study:
        raise HTTPException(status_code=404, detail="Study not found")

    symbol   = study.symbol.split()[0].upper()
    study_dt = study.study_date
    study_dt_et = study_dt.astimezone(ET)
    day_start = datetime(study_dt_et.year, study_dt_et.month, study_dt_et.day, 4, 0, 0, tzinfo=ET).astimezone(timezone.utc)
    day_end   = datetime(study_dt_et.year, study_dt_et.month, study_dt_et.day, 22, 0, 0, tzinfo=ET).astimezone(timezone.utc)

    ticks = await _fetch_ticks(symbol, day_start, day_end)
    if not ticks:
        raise HTTPException(
            status_code=404,
            detail=(
                f"No tick data available for {symbol}. "
                "Raindrop charts require tick coverage (~608 US stocks via Dukascopy, "
                "or all symbols with a Massive paid plan)."
            ),
        )

    raindrops = aggregate_raindrops(ticks, bucket_seconds)
    return {
        "study_id":       str(study_id),
        "symbol":         symbol,
        "study_date":     study_dt.isoformat(),
        "bucket_seconds": bucket_seconds,
        "tick_count":     len(ticks),
        "raindrops": [
            {
                "timestamp":        rd.timestamp,
                "high":             rd.high,
                "low":              rd.low,
                "first_half_vwap":  rd.first_half_vwap,
                "second_half_vwap": rd.second_half_vwap,
                "volume":           rd.volume,
                "pressure":         rd.pressure,
            }
            for rd in raindrops
        ],
    }


@router.get("/file/{study_id}/{filename}")
async def serve_study_screenshot(study_id: str, filename: str):
    filepath = os.path.join(UPLOAD_DIR, study_id, filename)
    if not os.path.exists(filepath):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(filepath)


@router.get("/{study_id}/candles")
async def get_study_candles(
    study_id: UUID,
    frequency: str = Query("1min", regex="^(1sec|5sec|10sec|30sec|1min|5min|15min|daily)$"),
    force_refresh: bool = Query(False),
    ctx_days: int = Query(1, ge=0, le=60, description="Amount of historical context days prior to study"),
    db: AsyncSession = Depends(get_db),
):
    """
    Fetch full-day OHLCV candles for a chart study's symbol+date.
    Results are cached in candle_cache to avoid repeated provider fetches.
    """
    result = await db.execute(select(ChartStudy).where(ChartStudy.id == study_id))
    study = result.scalar_one_or_none()
    if not study:
        raise HTTPException(status_code=404, detail="Study not found")

    symbol = study.symbol.split()[0].upper()  # strip option suffix if any
    study_dt = study.study_date

    # ── Sub-minute frequencies: fetch pre-aggregated second bars from data-service ──
    # The data-service /candles endpoint already maps 5sec/10sec/30sec to
    # Polygon /v2/aggs/ticker/range/{N}/second — no Python-side aggregation needed.
    if frequency in TICK_FREQUENCIES:
        study_dt_et = study_dt.astimezone(ET)
        day_start = datetime(study_dt_et.year, study_dt_et.month, study_dt_et.day, 4, 0, 0, tzinfo=ET).astimezone(timezone.utc)
        day_end   = datetime(study_dt_et.year, study_dt_et.month, study_dt_et.day, 22, 0, 0, tzinfo=ET).astimezone(timezone.utc)
        raw_candles = await _fetch_candles_ds(symbol, day_start, day_end, frequency)
        if not raw_candles:
            raise HTTPException(
                status_code=404,
                detail=f"No sub-minute candle data available for {symbol}. "
                       "Requires Massive/Polygon API key with second-aggregate access.",
            )
        return {
            "study_id": str(study_id), "symbol": symbol,
            "frequency": frequency, "study_date": study_dt.isoformat(),
            "candles": raw_candles, "source": "data_service",
        }

    # Use ET calendar date to build the window so studies created after 8 PM ET
    # (which roll to the next UTC date) still fetch the correct trading day.
    study_dt_et = study_dt.astimezone(ET)
    study_day_start = datetime(study_dt_et.year, study_dt_et.month, study_dt_et.day, 0, 0, 0, tzinfo=ET).astimezone(timezone.utc)
    if frequency == "daily":
        start_dt = study_day_start - timedelta(days=365)
    else:
        current_dt = study_day_start
        days_to_sub = ctx_days
        while days_to_sub > 0:
            current_dt -= timedelta(days=1)
            if current_dt.weekday() < 5:
                days_to_sub -= 1
        start_dt = current_dt

    end_dt = study_day_start + timedelta(days=1) - timedelta(seconds=1)

    # Check cache first
    if not force_refresh:
        cached = await db.execute(
            select(CandleCache)
            .where(
                CandleCache.symbol == symbol,
                CandleCache.frequency == frequency,
                CandleCache.timestamp >= start_dt,
                CandleCache.timestamp <= end_dt,
            )
            .order_by(CandleCache.timestamp)
        )
        candles = cached.scalars().all()
        if candles:
            return {
                "study_id": str(study_id),
                "symbol": symbol,
                "frequency": frequency,
                "study_date": study_dt.isoformat(),
                "candles": [
                    {
                        "timestamp": c.timestamp.isoformat(),
                        "open": c.open, "high": c.high,
                        "low": c.low, "close": c.close,
                        "volume": c.volume,
                    }
                    for c in candles
                ],
                "source": "cache",
            }

    # Fetch from data-service (Massive/Polygon)
    raw_candles = await _fetch_candles_ds(symbol, start_dt, end_dt, frequency)

    if not raw_candles:
        raise HTTPException(
            status_code=404,
            detail=f"No candle data available for {symbol} on this date."
        )

    # Cache the results
    if raw_candles:
        values = []
        for c in raw_candles:
            c_dt = datetime.fromisoformat(c["timestamp"])
            if c_dt.tzinfo is None:
                c_dt = c_dt.replace(tzinfo=timezone.utc)
            values.append({
                "symbol": symbol,
                "frequency": frequency,
                "timestamp": c_dt,
                "open": c["open"], "high": c["high"],
                "low": c["low"], "close": c["close"],
                "volume": c["volume"],
            })

        chunk_size = 500
        for i in range(0, len(values), chunk_size):
            chunk = values[i:i + chunk_size]
            stmt = pg_insert(CandleCache).values(chunk)
            stmt = stmt.on_conflict_do_update(
                index_elements=["symbol", "frequency", "timestamp"],
                set_={
                    "open": stmt.excluded.open,
                    "high": stmt.excluded.high,
                    "low": stmt.excluded.low,
                    "close": stmt.excluded.close,
                    "volume": stmt.excluded.volume,
                }
            )
            await db.execute(stmt)
        await db.flush()

    return {
        "study_id": str(study_id),
        "symbol": symbol,
        "frequency": frequency,
        "study_date": study_dt.isoformat(),
        "candles": raw_candles,
        "source": "massive",
    }
