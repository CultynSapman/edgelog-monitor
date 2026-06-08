from sqlalchemy import Column, String, Float, Integer, DateTime, Text, Enum, Boolean, JSON
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.sql import func
import uuid
import enum

from app.core.database import Base


class AssetType(str, enum.Enum):
    stock = "stock"
    option = "option"
    future = "future"


class Side(str, enum.Enum):
    long = "long"
    short = "short"


class Trade(Base):
    __tablename__ = "trades"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    # Core trade fields
    symbol = Column(String(32), nullable=False, index=True)
    asset_type = Column(Enum(AssetType), nullable=False, default=AssetType.stock)
    side = Column(Enum(Side), nullable=False)
    quantity = Column(Float, nullable=False)

    # Pricing
    entry_price = Column(Float, nullable=False)
    exit_price = Column(Float, nullable=True)
    entry_time = Column(DateTime(timezone=True), nullable=False, index=True)
    exit_time = Column(DateTime(timezone=True), nullable=True)

    # P&L
    gross_pnl = Column(Float, nullable=True)
    commissions = Column(Float, nullable=True, default=0.0)
    net_pnl = Column(Float, nullable=True)

    # Options specific
    expiration_date = Column(DateTime(timezone=True), nullable=True)
    strike_price = Column(Float, nullable=True)
    option_type = Column(String(4), nullable=True)  # "call" | "put"
    underlying_symbol = Column(String(16), nullable=True)

    # Futures specific
    contract_multiplier = Column(Float, nullable=True, default=1.0)

    # Risk management
    stop_loss = Column(Float, nullable=True)
    target_price = Column(Float, nullable=True)
    planned_rr = Column(Float, nullable=True)
    actual_rr = Column(Float, nullable=True)
    stop_loss_hit = Column(Boolean, nullable=True)
    target_hit = Column(Boolean, nullable=True)

    # Screenshots — list of relative file paths
    screenshots = Column(JSON, nullable=True, default=list)

    # Journal
    notes = Column(Text, nullable=True)
    annotations = Column(JSON, nullable=True, default=list)  # chart annotations/drawings
    tags = Column(JSON, nullable=True, default=list)
    emotion_tag = Column(String(64), nullable=True)  # e.g. "fomo", "revenge", "disciplined"
    setup_type = Column(String(64), nullable=True)   # e.g. "breakout", "fade", "earnings"
    rating = Column(Integer, nullable=True)           # 1-5 self-rating

    # Import tracking
    broker_trade_id = Column(String(128), nullable=True, unique=True)
    import_source = Column(String(32), nullable=True)  # "csv"

    # Replay cache flag
    candle_data_cached = Column(Boolean, default=False)
