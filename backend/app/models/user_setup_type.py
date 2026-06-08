from sqlalchemy import Column, String, DateTime
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid

from app.core.database import Base


class UserSetupType(Base):
    """User-defined custom setup types for chart studies."""
    __tablename__ = "user_setup_types"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    name = Column(String(64), nullable=False, unique=True, index=True)
