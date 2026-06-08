from sqlalchemy import Column, String, DateTime, JSON
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid

from app.core.database import Base


class SavedScan(Base):
    """A named, reusable scanner filter set (server-side, replaces localStorage presets)."""
    __tablename__ = "saved_scans"

    id         = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    name    = Column(String(128), nullable=False)
    filters = Column(JSON, nullable=False, default=dict)
