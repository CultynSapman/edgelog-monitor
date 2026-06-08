import json
from datetime import datetime, timezone
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.setup_glossary import SetupGlossary

router = APIRouter()


class GlossaryBlock(BaseModel):
    model_config = ConfigDict(extra='allow')
    id: str
    type: str   # heading | text | image | drawing
    content: str


class GlossarySaveRequest(BaseModel):
    blocks: List[GlossaryBlock]


@router.get("/")
async def list_glossary(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(SetupGlossary).order_by(SetupGlossary.setup_type))
    entries = result.scalars().all()
    return [
        {
            "setup_type": e.setup_type,
            "block_count": len(json.loads(e.blocks_json or "[]")),
            "updated_at": e.updated_at,
        }
        for e in entries
    ]


@router.get("/{setup_type}")
async def get_glossary(setup_type: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(SetupGlossary).where(SetupGlossary.setup_type == setup_type)
    )
    entry = result.scalar_one_or_none()
    if not entry:
        return {"setup_type": setup_type, "blocks": []}
    return {"setup_type": setup_type, "blocks": json.loads(entry.blocks_json or "[]")}


@router.put("/{setup_type}")
async def save_glossary(
    setup_type: str,
    body: GlossarySaveRequest,
    db: AsyncSession = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    blocks_json = json.dumps([b.model_dump() for b in body.blocks])
    stmt = (
        pg_insert(SetupGlossary)
        .values(setup_type=setup_type, blocks_json=blocks_json, updated_at=now)
        .on_conflict_do_update(
            index_elements=["setup_type"],
            set_={"blocks_json": blocks_json, "updated_at": now},
        )
    )
    await db.execute(stmt)
    await db.commit()
    return {"ok": True}


@router.delete("/{setup_type}", status_code=204)
async def delete_glossary(setup_type: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(SetupGlossary).where(SetupGlossary.setup_type == setup_type)
    )
    entry = result.scalar_one_or_none()
    if entry:
        await db.delete(entry)
        await db.commit()
