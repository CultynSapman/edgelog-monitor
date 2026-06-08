from sqlalchemy import Column, String, Text, Date, DateTime
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid

from app.core.database import Base


MOOD_OPTIONS = ["great", "good", "neutral", "off", "bad"]
MARKET_CONDITIONS = ["trending", "ranging", "volatile", "low_volume", "news_driven", "choppy"]


class DailyNote(Base):
    __tablename__ = "daily_notes"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    date = Column(Date(), nullable=False, unique=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    note = Column(Text, nullable=True)               # general journal entry
    mood = Column(String(32), nullable=True)         # how you felt going in
    market_conditions = Column(String(64), nullable=True)
    goals = Column(Text, nullable=True)              # what you planned to do
    lessons = Column(Text, nullable=True)            # what you learned
