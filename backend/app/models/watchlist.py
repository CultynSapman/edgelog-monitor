from sqlalchemy import Column, String, Date, DateTime, Text, Integer, ForeignKey, Boolean
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid

from app.core.database import Base


class Watchlist(Base):
    """A named watchlist. Exactly one row has kind='daily' (the date-bucketed list);
    all others are kind='static' (persistent named lists)."""
    __tablename__ = "watchlists"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    name = Column(String(128), nullable=False)
    kind = Column(String(16), nullable=False, default="static")  # "daily" | "static"
    position = Column(Integer, nullable=False, default=0)
    color = Column(String(16), nullable=True)
    # When true, this list's symbols are kept streaming in the background (warm set) so
    # the tick recorder buffers them for the gap-fill / navigation continuity.
    live = Column(Boolean, nullable=False, server_default="false")


class WatchlistItem(Base):
    __tablename__ = "watchlist_items"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    watchlist_id = Column(
        UUID(as_uuid=True), ForeignKey("watchlists.id", ondelete="CASCADE"),
        nullable=True, index=True,
    )

    # target_date is used only by the daily watchlist (kind="daily"); null for static lists.
    target_date = Column(Date, nullable=True, index=True)

    symbol = Column(String(32), nullable=False)
    setup_type = Column(String(64), nullable=True)
    notes = Column(Text, nullable=True)
