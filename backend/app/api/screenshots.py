import os
import uuid
import aiofiles
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from uuid import UUID

from app.core.database import get_db
from app.models.trade import Trade

router = APIRouter()

UPLOAD_DIR = "/app/uploads/screenshots"
ALLOWED_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp"}
MAX_SIZE_MB = 10


@router.post("/{trade_id}")
async def upload_screenshot(
    trade_id: UUID,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")

    if file.content_type not in ALLOWED_TYPES:
        raise HTTPException(status_code=400, detail=f"File type not allowed: {file.content_type}")

    content = await file.read()
    if len(content) > MAX_SIZE_MB * 1024 * 1024:
        raise HTTPException(status_code=400, detail=f"File too large (max {MAX_SIZE_MB}MB)")

    # Store under trade's own folder
    trade_dir = os.path.join(UPLOAD_DIR, str(trade_id))
    os.makedirs(trade_dir, exist_ok=True)

    ext = file.filename.rsplit(".", 1)[-1] if "." in file.filename else "jpg"
    filename = f"{uuid.uuid4()}.{ext}"
    filepath = os.path.join(trade_dir, filename)

    async with aiofiles.open(filepath, "wb") as f:
        await f.write(content)

    # Append to trade's screenshot list
    rel_path = f"{trade_id}/{filename}"
    screenshots = trade.screenshots or []
    screenshots.append(rel_path)
    trade.screenshots = screenshots
    await db.flush()

    return {"path": rel_path, "filename": filename, "screenshots": screenshots}


@router.delete("/{trade_id}/{filename}")
async def delete_screenshot(
    trade_id: UUID,
    filename: str,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Trade).where(Trade.id == trade_id))
    trade = result.scalar_one_or_none()
    if not trade:
        raise HTTPException(status_code=404, detail="Trade not found")

    rel_path = f"{trade_id}/{filename}"
    filepath = os.path.join(UPLOAD_DIR, rel_path)

    if os.path.exists(filepath):
        os.remove(filepath)

    screenshots = [s for s in (trade.screenshots or []) if s != rel_path]
    trade.screenshots = screenshots
    await db.flush()

    return {"screenshots": screenshots}


@router.get("/file/{trade_id}/{filename}")
async def serve_screenshot(trade_id: str, filename: str):
    filepath = os.path.join(UPLOAD_DIR, trade_id, filename)
    if not os.path.exists(filepath):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(filepath)
