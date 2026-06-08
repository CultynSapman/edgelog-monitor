from sqlalchemy import Column, String, Float, DateTime, Boolean, Text, Integer, JSON, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func
import uuid

from app.core.database import Base

# Cross-dialect column types: native UUID / JSONB on Postgres (the full app, unchanged),
# generic char-UUID / JSON on SQLite (the monitor image). Variants only alter the SQLite
# DDL/binding path — Postgres behavior is identical to before.
_UUID = Uuid(as_uuid=True)
_JSON = JSONB().with_variant(JSON(), "sqlite")


class PriceAlert(Base):
    """A price-level alert for a symbol. Generated from watchlist notes by the LLM, or
    created manually. One-shot: when it fires, ``active`` flips to False and the trigger
    details are recorded. Re-arm by setting ``active`` back to True."""
    __tablename__ = "price_alerts"

    id           = Column(_UUID, primary_key=True, default=uuid.uuid4)
    created_at   = Column(DateTime(timezone=True), server_default=func.now())
    updated_at   = Column(DateTime(timezone=True), onupdate=func.now())

    symbol       = Column(String(32), nullable=False, index=True)
    operator     = Column(String(8),  nullable=False)            # "above" | "below" | "touch"
    threshold    = Column(Float,      nullable=True)             # null for indicator targets
    reason       = Column(Text,       nullable=True)             # LLM rationale / source note

    # Indicator-relative target: when target_type="indicator", the comparison level is
    # recomputed live (EMA/SMA/VWAP) by the evaluator instead of using `threshold`.
    target_type         = Column(String(12), nullable=False, default="price")  # "price" | "indicator"
    indicator           = Column(String(12), nullable=True)      # "ema" | "sma" | "vwap"
    indicator_period    = Column(Integer,    nullable=True)      # e.g. 20 (null for vwap)
    indicator_timeframe = Column(String(12), nullable=True)      # "daily" | "intraday"
    band_pct            = Column(Float,      nullable=True, default=0.1)  # touch tolerance %
    last_level          = Column(Float,      nullable=True)       # latest computed level (for UI)

    # Gap-zone target (Drendel support/resistance gaps): when target_type="gap" the evaluator
    # finds the nearest open gap band and fires when price ENTERS it (bottom ≤ price ≤ top).
    gap_kind   = Column(String(12), nullable=True)   # "support" | "resistance"
    gap_top    = Column(Float,      nullable=True)   # current watched zone top    (for chart band)
    gap_bottom = Column(Float,      nullable=True)   # current watched zone bottom

    source       = Column(String(16), nullable=False, default="llm")   # "llm" | "manual"
    watchlist_id = Column(_UUID, nullable=True)                # list it was generated from

    # ── Compound (multi-stage) alerts ────────────────────────────────────────
    # combine=None → single condition uses the columns above. Otherwise `stages` holds an
    # ordered list of condition dicts and the columns above are unused.
    combine        = Column(String(12), nullable=True)          # None | "sequence" | "and"
    stages         = Column(_JSON, nullable=True)               # [ {condition dict}, ... ]
    current_stage  = Column(Integer, nullable=False, default=0)
    awaiting_cross = Column(Boolean, nullable=False, default=False)  # seq: require false→true re-cross
    expires_at     = Column(DateTime(timezone=True), nullable=True)
    notify_steps   = Column(Boolean, nullable=False, default=True)   # ping when a sequence advances

    active        = Column(Boolean, nullable=False, default=True, index=True)
    triggered_at  = Column(DateTime(timezone=True), nullable=True)
    trigger_price = Column(Float, nullable=True)
