from sqlalchemy import Column, String, Float, DateTime, Integer, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid

from app.core.database import Base


class CandleCache(Base):
    """Stores fetched OHLCV candles to avoid re-fetching."""
    __tablename__ = "candle_cache"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    fetched_at = Column(DateTime(timezone=True), server_default=func.now())

    symbol = Column(String(32), nullable=False, index=True)
    frequency = Column(String(8), nullable=False)  # "1min", "5min", "daily"
    timestamp = Column(DateTime(timezone=True), nullable=False, index=True)

    open = Column(Float, nullable=False)
    high = Column(Float, nullable=False)
    low = Column(Float, nullable=False)
    close = Column(Float, nullable=False)
    volume = Column(Integer, nullable=False)

    __table_args__ = (
        UniqueConstraint("symbol", "frequency", "timestamp", name="uq_candle"),
    )
