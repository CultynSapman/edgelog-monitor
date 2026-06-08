from pydantic import BaseModel, Field
from typing import Optional, List
from datetime import datetime
from uuid import UUID
from app.models.trade import AssetType, Side


class TradeBase(BaseModel):
    symbol: str
    asset_type: AssetType = AssetType.stock
    side: Side
    quantity: float
    entry_price: float
    exit_price: Optional[float] = None
    entry_time: datetime
    exit_time: Optional[datetime] = None
    commissions: Optional[float] = 0.0
    expiration_date: Optional[datetime] = None
    strike_price: Optional[float] = None
    option_type: Optional[str] = None
    underlying_symbol: Optional[str] = None
    contract_multiplier: Optional[float] = 1.0
    notes: Optional[str] = None
    tags: Optional[List[str]] = []
    emotion_tag: Optional[str] = None
    setup_type: Optional[str] = None
    rating: Optional[int] = Field(None, ge=1, le=5)


class TradeCreate(TradeBase):
    broker_trade_id: Optional[str] = None
    import_source: Optional[str] = "manual"


class TradeUpdate(BaseModel):
    notes: Optional[str] = None
    tags: Optional[List[str]] = None
    annotations: Optional[list] = None
    emotion_tag: Optional[str] = None
    setup_type: Optional[str] = None
    rating: Optional[int] = Field(None, ge=1, le=5)
    exit_price: Optional[float] = None
    exit_time: Optional[datetime] = None


class TradeOut(TradeBase):
    id: UUID
    created_at: datetime
    gross_pnl: Optional[float] = None
    net_pnl: Optional[float] = None
    annotations: Optional[list] = None
    screenshots: Optional[list] = None
    candle_data_cached: bool = False
    import_source: Optional[str] = None

    class Config:
        from_attributes = True


class TradeListResponse(BaseModel):
    trades: List[TradeOut]
    total: int
    page: int
    page_size: int
