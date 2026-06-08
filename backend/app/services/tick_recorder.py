"""Server-side rolling tick recorder.

Folds live trades (from the WS fan-out) into per-symbol rolling 1-second OHLCV bars,
kept for a bounded window (~20 min). This lets the candle assembler fill the Polygon
15-minute-delay gap with the *same consolidated ticks the chart streamed*, and gives
continuity when you navigate back to a symbol within the window.

Bucketing uses the **server receive-time**, not the upstream trade timestamp — Tradier
emits last-trade snapshots whose timestamps can be a prior session's print (esp.
pre/post-market), so trusting them would scatter bars across the wrong times.

All methods are synchronous (no ``await``), so they are safe to call from the single
asyncio event loop without locking: ``record`` is invoked from the feed's read loop and
``bars_since`` from request handlers, and neither yields mid-operation.
"""
from __future__ import annotations

import time
from collections import OrderedDict
from datetime import datetime, timezone

from app.core.config import settings

# Bar interval (seconds) per chart frequency — mirrors the frontend BUCKET map so
# re-aggregation lands on the same boundaries as Polygon/Alpaca bars.
_FREQ_SEC = {
    "1s": 1, "5s": 5, "15s": 15, "30s": 30,
    "1min": 60, "5min": 300, "15min": 900, "30min": 1800,
    "1H": 3600, "4H": 14400,
}


class _Bar:
    __slots__ = ("t", "o", "h", "l", "c", "v")

    def __init__(self, t: int, p: float) -> None:
        self.t = t
        self.o = self.h = self.l = self.c = p
        self.v = 0.0


class TickRecorder:
    def __init__(self) -> None:
        self._bucket = max(1, int(getattr(settings, "LIVE_RECORD_BUCKET_SEC", 1)))
        self._window = max(60, int(getattr(settings, "LIVE_RECORD_WINDOW_MIN", 20)) * 60)
        self._bars: dict[str, "OrderedDict[int, _Bar]"] = {}

    # ── ingest ────────────────────────────────────────────────────────────────
    def record(self, symbol: str | None, price, volume=None, ts_ms=None) -> None:
        """Fold one trade into the current receive-time bucket for ``symbol``."""
        if not getattr(settings, "LIVE_RECORD_ENABLED", True):
            return
        if not symbol or price is None:
            return
        try:
            p = float(price)
        except (TypeError, ValueError):
            return
        try:
            vol = max(0.0, float(volume)) if volume is not None else 0.0
        except (TypeError, ValueError):
            vol = 0.0

        sym = symbol.upper()
        now = time.time()
        bstart = int(now // self._bucket) * self._bucket
        bars = self._bars.get(sym)
        if bars is None:
            bars = self._bars[sym] = OrderedDict()
        bar = bars.get(bstart)
        if bar is None:
            bar = bars[bstart] = _Bar(bstart, p)
        else:
            if p > bar.h:
                bar.h = p
            if p < bar.l:
                bar.l = p
            bar.c = p
        bar.v += vol
        self._trim(bars, now)

    def _trim(self, bars: "OrderedDict[int, _Bar]", now: float) -> None:
        cutoff = now - self._window
        while bars:
            oldest = next(iter(bars))
            if oldest < cutoff:
                bars.popitem(last=False)
            else:
                break

    # ── query ───────────────────────────────────────────────────────────────--
    def stats(self) -> dict[str, int]:
        """{symbol: buffered 1s-bar count} for symbols with data — for status/debug."""
        return {sym: len(bars) for sym, bars in self._bars.items() if bars}

    def coverage_start(self, symbol: str | None) -> datetime | None:
        """Earliest buffered bar time (tz-aware UTC), or None if the symbol is cold."""
        bars = self._bars.get((symbol or "").upper())
        if not bars:
            return None
        return datetime.fromtimestamp(next(iter(bars)), tz=timezone.utc)

    def bars_since(self, symbol: str | None, since: datetime | None, frequency: str) -> list[dict]:
        """Re-aggregate the internal 1s bars up to ``frequency``; return bars strictly after ``since``.

        Returns ``[{timestamp, open, high, low, close, volume}]`` with ``+00:00`` UTC
        timestamps (matching Polygon/Alpaca), so the frontend's dedup/merge lines up.
        """
        bars = self._bars.get((symbol or "").upper())
        if not bars:
            return []
        step = _FREQ_SEC.get(frequency, 60)
        since_ts = since.timestamp() if since else 0.0

        agg: "OrderedDict[int, _Bar]" = OrderedDict()
        for sec, b in bars.items():
            bucket = (sec // step) * step
            ab = agg.get(bucket)
            if ab is None:
                ab = agg[bucket] = _Bar(bucket, b.o)
                ab.h, ab.l, ab.c, ab.v = b.h, b.l, b.c, b.v
            else:
                if b.h > ab.h:
                    ab.h = b.h
                if b.l < ab.l:
                    ab.l = b.l
                ab.c = b.c
                ab.v += b.v

        out: list[dict] = []
        for bucket in sorted(agg):
            if bucket <= since_ts:
                continue
            ab = agg[bucket]
            out.append({
                "timestamp": datetime.fromtimestamp(bucket, tz=timezone.utc).isoformat(),
                "open": round(ab.o, 6), "high": round(ab.h, 6),
                "low": round(ab.l, 6), "close": round(ab.c, 6),
                "volume": round(ab.v, 4),
            })
        return out


# module-level singleton, shared by the feed (writer) and the assembler (reader)
recorder = TickRecorder()
