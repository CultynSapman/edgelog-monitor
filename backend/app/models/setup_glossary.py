from sqlalchemy import Column, String, Text, DateTime
from sqlalchemy.sql import func

from app.core.database import Base


class SetupGlossary(Base):
    """Block-based glossary entry per setup type."""
    __tablename__ = "setup_glossary"

    setup_type = Column(String(64), primary_key=True)
    blocks_json = Column(Text, nullable=False, default='[]')
    updated_at = Column(DateTime(timezone=True), server_default=func.now())
