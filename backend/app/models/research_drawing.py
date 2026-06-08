from sqlalchemy import Column, String, Float, DateTime, BigInteger, Boolean, Text, Integer
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid

from app.core.database import Base


class ResearchDrawing(Base):
    """Persistent drawing annotations attached to a symbol (not a study or trade)."""
    __tablename__ = "research_drawings"

    id         = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    symbol     = Column(String(32), nullable=False, index=True)
    type       = Column(String(16), nullable=False)  # hline|segment|ray|rect|text

    price1     = Column(Float, nullable=True)
    price2     = Column(Float, nullable=True)
    time1      = Column(BigInteger, nullable=True)   # unix ms; null = no time anchor
    time2      = Column(BigInteger, nullable=True)

    color      = Column(String(16), nullable=False, default='#D85A30')
    line_width = Column(Integer, nullable=False, default=1)
    extend_left  = Column(Boolean, nullable=False, default=False)
    extend_right = Column(Boolean, nullable=False, default=True)
    text       = Column(Text, nullable=True)
