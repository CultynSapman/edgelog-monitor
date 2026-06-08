from sqlalchemy import Column, String, Text, DateTime, JSON, Integer
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid

from app.core.database import Base

STUDY_SETUP_TYPES = [
    "breakout", "breakdown", "consolidation", "gap", "trend_continuation",
    "reversal", "support_bounce", "resistance_reject", "vwap_reclaim",
    "earnings_reaction", "news_catalyst", "other"
]

STUDY_TIMEFRAMES = ["1min", "5min", "15min", "30min", "1hr", "4hr", "daily", "weekly"]


class ChartStudy(Base):
    __tablename__ = "chart_studies"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    symbol = Column(String(32), nullable=False, index=True)
    study_date = Column(DateTime(timezone=True), nullable=False, index=True)
    timeframe = Column(String(16), nullable=True)
    setup_type = Column(String(64), nullable=True)

    # What you observed
    notes = Column(Text, nullable=True)
    what_to_watch = Column(Text, nullable=True)   # what would confirm the setup
    outcome = Column(Text, nullable=True)          # what actually happened after

    # Tags for filtering
    tags = Column(JSON, nullable=True, default=list)

    # Screenshots of the chart
    screenshots = Column(JSON, nullable=True, default=list)

    # Interactive canvas markers and comments
    annotations = Column(JSON, nullable=True, default=list)

    # Custom context depth override (T-x)
    context_days = Column(Integer, nullable=True)

    # Rating — how good was this setup in hindsight
    rating = Column(String(8), nullable=True)  # "A", "B", "C"
