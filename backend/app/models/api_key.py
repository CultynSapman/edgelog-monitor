from sqlalchemy import Column, String, LargeBinary, DateTime
from sqlalchemy.sql import func

from app.core.database import Base


class ApiKeyConfig(Base):
    """Encrypted, DB-stored override for a data-provider API key.

    When a row exists for a provider, its decrypted value takes priority over the
    corresponding ``*_API_KEY`` env/settings value. Lets users manage keys live from
    the Settings page without editing .env or restarting Docker.
    """
    __tablename__ = "api_keys"

    provider            = Column(String(32), primary_key=True)   # e.g. "finnhub", "alpaca"
    encrypted_value     = Column(LargeBinary, nullable=True)      # primary key (Fernet token)
    encrypted_secondary = Column(LargeBinary, nullable=True)      # e.g. Alpaca API secret
    updated_at          = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
