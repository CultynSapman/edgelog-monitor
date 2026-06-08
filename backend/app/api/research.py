import asyncio
import json
import logging
import time
from datetime import datetime, timezone, timedelta
from typing import Optional
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import select

from app.data.universes import UNIVERSES
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.models.research_drawing import ResearchDrawing
from app.models.saved_scan import SavedScan
from app.services import candle_assembler

logger = logging.getLogger(__name__)
router = APIRouter()

POLYGON_BASE = "https://api.polygon.io"

# ── Frequency map ─────────────────────────────────────────────────────────────
FREQ_MAP = {
    "1s":    (1,  "second"),
    "5s":    (5,  "second"),
    "15s":   (15, "second"),
    "30s":   (30, "second"),
    "1min":  (1,  "minute"),
    "5min":  (5,  "minute"),
    "15min": (15, "minute"),
    "1H":    (1,  "hour"),
    "4H":    (4,  "hour"),
    "daily": (1,  "day"),
    "weekly":(1,  "week"),
}

# ── In-memory reference cache ─────────────────────────────────────────────────
# Holds {symbol: {sector, market_cap, exchange, name}} — populated from
# Polygon /v3/reference/tickers. Never written to DB.
_ref_cache: dict[str, dict] = {}
_ref_cache_fetched_at: float = 0.0
_ref_cache_fetching: bool = False
_REF_CACHE_TTL = 86_400  # 24 hours


async def _ensure_ref_cache() -> None:
    global _ref_cache, _ref_cache_fetched_at, _ref_cache_fetching
    now = time.time()
    if _ref_cache and (now - _ref_cache_fetched_at) < _REF_CACHE_TTL:
        return
    if _ref_cache_fetching:
        return  # another request is already populating it
    if not settings.MASSIVE_API_KEY:
        return

    _ref_cache_fetching = True
    try:
        new_cache: dict[str, dict] = {}
        url = f"{POLYGON_BASE}/v3/reference/tickers"
        params: dict = {
            "market": "stocks", "active": "true",
            "limit": 1000, "apiKey": settings.MASSIVE_API_KEY,
        }
        async with httpx.AsyncClient(timeout=60) as client:
            while url:
                resp = await client.get(url, params=params)
                if resp.status_code != 200:
                    logger.warning("Ref cache fetch failed: HTTP %s", resp.status_code)
                    break
                # Parse each page in a thread — blocking the event loop here
                # causes all concurrent requests to stall during cache population.
                body = await asyncio.to_thread(resp.json)
                for t in body.get("results", []):
                    new_cache[t["ticker"]] = {
                        "sector":     t.get("sic_description", ""),
                        "market_cap": t.get("market_cap"),
                        "exchange":   t.get("primary_exchange", ""),
                        "name":       t.get("name", ""),
                    }
                next_url = body.get("next_url")
                url = next_url  # None stops the loop
                params = {"apiKey": settings.MASSIVE_API_KEY}  # next_url has other params baked in

        if new_cache:
            _ref_cache = new_cache
            _ref_cache_fetched_at = time.time()
            logger.info("Ref cache populated: %d symbols", len(_ref_cache))
    except Exception as exc:
        logger.error("Ref cache error: %s", exc)
    finally:
        _ref_cache_fetching = False


# ── Market cap tier helper ────────────────────────────────────────────────────
def _cap_tier(market_cap: Optional[float]) -> str:
    if not market_cap:
        return "unknown"
    if market_cap < 300_000_000:
        return "micro"
    if market_cap < 2_000_000_000:
        return "small"
    if market_cap < 10_000_000_000:
        return "mid"
    if market_cap < 200_000_000_000:
        return "large"
    return "mega"


# ── Core scan pipeline ────────────────────────────────────────────────────────
async def _run_scan_pipeline(
    symbol_contains: Optional[str] = None,
    price_min: Optional[float] = None,
    price_max: Optional[float] = None,
    change_pct_min: Optional[float] = None,
    change_pct_max: Optional[float] = None,
    rel_volume_min: Optional[float] = None,
    adr_pct_min: Optional[float] = None,
    market_cap_tier: Optional[str] = None,
    sector: Optional[str] = None,
    exchange: Optional[str] = None,
    ma_above: Optional[int] = None,
    # ── New filters ───────────────────────────────────────────────────────────
    volume_min: Optional[float] = None,         # absolute day volume
    gap_pct_min: Optional[float] = None,        # gap up % (open vs prev close)
    gap_pct_max: Optional[float] = None,        # gap down % cap
    above_vwap: Optional[bool] = None,          # True=above, False=below, None=any
    dcr_min: Optional[float] = None,            # day close rate % min (0-100)
    dcr_max: Optional[float] = None,            # day close rate % max
    wcr_min: Optional[float] = None,            # week close rate % min
    near_52w_high_pct: Optional[float] = None,  # within X% below 52w high
    avg_dollar_vol_min: Optional[float] = None, # avg daily $ volume min
    ma_below: Optional[int] = None,             # price below N-period SMA
    universe: Optional[str] = None,            # restrict to a named index universe
    spread_pct_max: Optional[float] = None,     # max bid/ask spread % (liquidity)
    premarket_change_min: Optional[float] = None,  # min last-price vs prev-close % (pre-open move)
    premarket_vol_min: Optional[float] = None,  # min accumulated (premarket) volume
    float_min: Optional[float] = None,          # min free float (shares outstanding)
    float_max: Optional[float] = None,          # max free float — low-float runners
    has_news: Optional[bool] = None,            # only symbols with a news article in last ~48h
    days_to_cover_min: Optional[float] = None,  # min short-interest days-to-cover (squeeze)
    **_extra,  # absorb unknown keys from AI JSON
) -> tuple[list[dict], bool]:
    """
    Returns (results, ma_skipped). ma_skipped=True means ma_above was requested
    but not applied because too many candidates remained after other filters.
    """
    if not settings.MASSIVE_API_KEY:
        raise HTTPException(status_code=503, detail="MASSIVE_API_KEY not configured")

    # Populate reference cache (lazy, non-blocking if already fetching)
    await _ensure_ref_cache()

    # Fetch snapshot for all US equity tickers
    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.get(
            f"{POLYGON_BASE}/v2/snapshot/locale/us/markets/stocks/tickers",
            params={"apiKey": settings.MASSIVE_API_KEY, "include_otc": "false"},
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Polygon snapshot error: HTTP {resp.status_code}")

    # Parse + filter in a thread — resp.json() on 10k+ tickers is CPU-bound and
    # would block the asyncio event loop for several seconds, making the app
    # appear hung and causing timeouts on all other concurrent requests.
    ref_snapshot = _ref_cache  # capture ref to avoid closure issues

    def _parse_and_filter() -> list[dict]:
        raw_tickers = resp.json().get("tickers", [])
        # Apply universe filter first — cheapest possible gate (set lookup)
        universe_set = UNIVERSES.get(universe) if universe else None
        if universe_set:
            raw_tickers = [t for t in raw_tickers if t.get("ticker") in universe_set]
        out: list[dict] = []
        for t in raw_tickers:
            sym = t.get("ticker", "")
            day = t.get("day", {})
            prev = t.get("prevDay", {})

            # On weekends / holidays the market hasn't traded today so `day`
            # has zero volume and no close price.  Promote `prevDay` (Friday's
            # session) to be the effective session so the scanner shows real data.
            market_closed = not day.get("v") and not day.get("c")
            eff  = prev if market_closed else day
            # When we promoted prevDay we no longer have the session before it,
            # so rel-volume cannot be computed — leave it as 0.
            eff_prev = {} if market_closed else prev

            price      = eff.get("c") or t.get("lastTrade", {}).get("p") or 0.0
            # Polygon returns todaysChangePerc=0 on weekends; compute open→close
            # change ourselves from the effective session when market is closed.
            raw_chg = t.get("todaysChangePerc", 0.0)
            if market_closed and eff.get("o") and eff.get("c") and eff["o"] > 0:
                change_pct = round((eff["c"] - eff["o"]) / eff["o"] * 100, 2)
            else:
                change_pct = raw_chg
            volume     = eff.get("v", 0)
            prev_vol   = eff_prev.get("v", 0)
            rel_volume = round(volume / prev_vol, 2) if prev_vol > 0 else 0.0
            day_h      = eff.get("h", price)
            day_l      = eff.get("l", price)
            range_pct  = round((day_h - day_l) / price * 100, 2) if price > 0 else 0.0
            vwap       = eff.get("vw")
            day_open   = eff.get("o", price)
            prev_close = eff_prev.get("c", 0.0)
            gap_pct    = round((day_open - prev_close) / prev_close * 100, 2) if prev_close > 0 else 0.0

            # ── Bid/ask spread % (liquidity) — from the snapshot's lastQuote, no extra call.
            #    Polygon NBBO fields: P=ask, p=bid.
            lq         = t.get("lastQuote", {})
            ask        = lq.get("P")
            bid        = lq.get("p")
            spread_pct = (
                round((ask - bid) / price * 100, 3)
                if ask and bid and price > 0 and ask >= bid else None
            )

            # ── Premarket / pre-open move — last trade vs the *true* prior close.
            #    Before the open this is the premarket move; intraday it is the move
            #    vs yesterday's close.  `min.av` is Polygon's accumulated-volume-today,
            #    which pre-open equals premarket cumulative volume.  NOTE: a precise
            #    premarket high / cumulative volume during RTH needs an extended-hours
            #    minute-agg call (04:00–09:30 ET) — left as a future hook.
            true_prev_close = prev.get("c", 0.0)
            last_price      = t.get("lastTrade", {}).get("p")
            premarket_change_pct = (
                round((last_price - true_prev_close) / true_prev_close * 100, 2)
                if last_price and true_prev_close and true_prev_close > 0 else None
            )
            premarket_vol = t.get("min", {}).get("av")

            ref          = ref_snapshot.get(sym, {})
            mktcap       = ref.get("market_cap")
            sym_sector   = ref.get("sector", "")
            sym_exchange = ref.get("exchange", "")
            sym_name     = ref.get("name", "")

            # ── Apply filters ─────────────────────────────────────────────────
            if symbol_contains and symbol_contains.upper() not in sym.upper():
                continue
            if price_min is not None and price < price_min:
                continue
            if price_max is not None and price > price_max:
                continue
            if change_pct_min is not None and change_pct < change_pct_min:
                continue
            if change_pct_max is not None and change_pct > change_pct_max:
                continue
            if rel_volume_min is not None and rel_volume < rel_volume_min:
                continue
            # adr_pct_min is applied post-enrichment against the *true* multi-day ADR
            # (see the DCR/ADR enrichment block below), not today's intraday range.
            if sector and sector.lower() not in sym_sector.lower():
                continue
            if exchange and exchange.upper() not in sym_exchange.upper():
                continue
            if volume_min is not None and volume < volume_min:
                continue
            if gap_pct_min is not None and gap_pct < gap_pct_min:
                continue
            if gap_pct_max is not None and gap_pct > gap_pct_max:
                continue
            if above_vwap is True and (vwap is None or price <= vwap):
                continue
            if above_vwap is False and (vwap is None or price >= vwap):
                continue
            if spread_pct_max is not None and (spread_pct is None or spread_pct > spread_pct_max):
                continue
            if premarket_change_min is not None and (
                premarket_change_pct is None or premarket_change_pct < premarket_change_min):
                continue
            if premarket_vol_min is not None and (premarket_vol is None or premarket_vol < premarket_vol_min):
                continue

            out.append({
                "symbol":     sym,
                "name":       sym_name,
                "price":      round(price, 4),
                "change_pct": round(change_pct, 2),
                "volume":     int(volume),
                "rel_volume": rel_volume,
                "range_pct":  range_pct,
                "gap_pct":    gap_pct,
                "vwap":       round(vwap, 4) if vwap else None,
                "spread_pct": spread_pct,
                "premarket_change_pct": premarket_change_pct,
                "premarket_vol": int(premarket_vol) if premarket_vol else None,
                "market_cap": mktcap,
                "cap_tier":   _cap_tier(mktcap),
                "sector":     sym_sector,
                "exchange":   sym_exchange,
            })
        return out

    results: list[dict] = await asyncio.to_thread(_parse_and_filter)

    # ── Cap tier filter ───────────────────────────────────────────────────────────
    # The bulk ref cache rarely includes market_cap, so we fetch it individually
    # for tickers that need it — but cap at 60 concurrent requests to avoid
    # timeouts on broad scans.  Results are already sorted by rel_volume so the
    # top-60 unknowns are the most relevant ones.
    if market_cap_tier and results:
        need_cap = [r for r in results if r["market_cap"] is None][:60]
        if need_cap:
            async with httpx.AsyncClient(timeout=15) as client:
                async def _fetch_cap(row: dict) -> None:
                    try:
                        r2 = await client.get(
                            f"{POLYGON_BASE}/v3/reference/tickers/{row['symbol']}",
                            params={"apiKey": settings.MASSIVE_API_KEY},
                        )
                        if r2.status_code == 200:
                            mc = r2.json().get("results", {}).get("market_cap")
                            row["market_cap"] = mc
                            row["cap_tier"] = _cap_tier(mc)
                    except Exception:
                        pass
                await asyncio.gather(*[_fetch_cap(r) for r in need_cap])
        results = [r for r in results if _cap_tier(r["market_cap"]) == market_cap_tier]

    # ── MA filter (only if few enough results to avoid N API calls) ───────────
    ma_skipped = False
    if (ma_above or ma_below) and results:
        if len(results) <= 20:
            filtered = []
            max_period = max(p for p in [ma_above, ma_below] if p)
            lookback_days = int(max_period * 1.5)
            to_date = datetime.now(tz=timezone.utc).strftime("%Y-%m-%d")
            from_ts = int((time.time() - lookback_days * 86400) * 1000)
            from_date = datetime.fromtimestamp(from_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d")

            async with httpx.AsyncClient(timeout=30) as client:
                for r in results:
                    try:
                        resp2 = await client.get(
                            f"{POLYGON_BASE}/v2/aggs/ticker/{r['symbol']}/range/1/day/{from_date}/{to_date}",
                            params={"adjusted": "true", "sort": "asc", "limit": 300, "apiKey": settings.MASSIVE_API_KEY},
                        )
                        if resp2.status_code == 200:
                            bars = resp2.json().get("results", [])
                            keep = True
                            if ma_above and len(bars) >= ma_above:
                                ma = sum(b["c"] for b in bars[-ma_above:]) / ma_above
                                if r["price"] <= ma:
                                    keep = False
                            if ma_below and len(bars) >= ma_below:
                                ma = sum(b["c"] for b in bars[-ma_below:]) / ma_below
                                if r["price"] >= ma:
                                    keep = False
                            if keep:
                                filtered.append(r)
                    except Exception:
                        filtered.append(r)  # include on error to be non-destructive
            results = filtered
        else:
            ma_skipped = True

    # ── DCR / WCR / U/D — batch fetch 20-day daily bars (≤50 results) ──────────
    dcr_skipped = False
    if results:
        if len(results) <= 50:
            to_date = datetime.now(tz=timezone.utc).strftime("%Y-%m-%d")
            # ~375 calendar days ≈ a full year of trading bars (≈252) — enough for a
            # true 52-week high/low and a real multi-day ADR. (Was ~35 days, which
            # made "hi_52w" really a 30-day high.) Mirrors get_stock_detail.
            from_date_hist = (datetime.now(tz=timezone.utc) - timedelta(days=375)).strftime("%Y-%m-%d")
            async with httpx.AsyncClient(timeout=30) as client:
                async def _fetch_dcr(row: dict) -> None:
                    try:
                        r2 = await client.get(
                            f"{POLYGON_BASE}/v2/aggs/ticker/{row['symbol']}/range/1/day/{from_date_hist}/{to_date}",
                            params={"adjusted": "true", "sort": "asc", "limit": 300, "apiKey": settings.MASSIVE_API_KEY},
                        )
                        if r2.status_code == 200:
                            bars = r2.json().get("results", [])
                            if bars:
                                n = min(20, len(bars))
                                b20 = bars[-n:]
                                row["dcr"] = round(sum(1 for b in b20 if b["c"] > b["o"]) / n * 100)
                                row["wcr"] = round(sum(1 for b in b20 if b["c"] > (b["h"] + b["l"]) / 2) / n * 100)
                                up = sum(1 for b in b20 if b["c"] > b["o"])
                                dn = n - up
                                row["ud_20"] = round(up / dn, 2) if dn > 0 else None
                                # True ADR%: avg of (high-low)/close over the last 20 bars.
                                row["adr_pct"] = round(
                                    sum((b["h"] - b["l"]) / b["c"] * 100 for b in b20 if b["c"] > 0) / n, 2
                                )
                                # True 52-week high/low over the last ~252 trading bars.
                                yr = bars[-252:]
                                row["hi_52w"] = max(b["h"] for b in yr)
                                row["lo_52w"] = min(b["l"] for b in yr)
                                vol_list = [b["v"] for b in bars]
                                row["avg_vol_50d"] = round(sum(vol_list[-50:]) / min(50, len(vol_list)))
                                row["avg_dollar_vol_50d"] = round(
                                    sum(b["v"] * b["c"] for b in bars[-50:]) / min(50, len(bars))
                                )
                    except Exception:
                        pass
                await asyncio.gather(*[_fetch_dcr(r) for r in results])
        else:
            dcr_skipped = True

    # ── Post-DCR filters (only applied when DCR data was fetched) ─────────────
    if not dcr_skipped and results:
        if dcr_min is not None:
            results = [r for r in results if r.get("dcr") is not None and r["dcr"] >= dcr_min]
        if dcr_max is not None:
            results = [r for r in results if r.get("dcr") is not None and r["dcr"] <= dcr_max]
        if wcr_min is not None:
            results = [r for r in results if r.get("wcr") is not None and r["wcr"] >= wcr_min]
        if adr_pct_min is not None:
            results = [r for r in results if r.get("adr_pct") is not None and r["adr_pct"] >= adr_pct_min]
        if near_52w_high_pct is not None:
            results = [
                r for r in results
                if r.get("hi_52w") and r["hi_52w"] > 0
                and (r["hi_52w"] - r["price"]) / r["hi_52w"] * 100 <= near_52w_high_pct
            ]
        if avg_dollar_vol_min is not None:
            results = [r for r in results if r.get("avg_dollar_vol_50d") is not None
                       and r["avg_dollar_vol_50d"] >= avg_dollar_vol_min]

    # ── Float / news / short-interest enrichment ──────────────────────────────
    # These hit one extra endpoint per symbol, so they run ONLY when the matching
    # filter is requested and only for a small (≤50) result set. Each is best-effort
    # and skips gracefully if the plan/endpoint is unavailable.
    want_float = float_min is not None or float_max is not None
    want_news  = bool(has_news)
    want_short = days_to_cover_min is not None
    if results and (want_float or want_news or want_short) and len(results) <= 50:
        async with httpx.AsyncClient(timeout=15) as client:
            async def _enrich_extra(row: dict) -> None:
                sym = row["symbol"]
                try:
                    if want_float:
                        rf = await client.get(
                            f"{POLYGON_BASE}/v3/reference/tickers/{sym}",
                            params={"apiKey": settings.MASSIVE_API_KEY},
                        )
                        if rf.status_code == 200:
                            tref = rf.json().get("results", {})
                            row["float_shares"] = (
                                tref.get("weighted_shares_outstanding")
                                or tref.get("share_class_shares_outstanding")
                            )
                    if want_news:
                        rn = await client.get(
                            f"{POLYGON_BASE}/v2/reference/news",
                            params={"ticker": sym, "limit": 1, "order": "desc",
                                    "sort": "published_utc", "apiKey": settings.MASSIVE_API_KEY},
                        )
                        if rn.status_code == 200:
                            arts = rn.json().get("results", [])
                            if arts:
                                pub = arts[0].get("published_utc", "")
                                try:
                                    pub_dt = datetime.fromisoformat(pub.replace("Z", "+00:00"))
                                    recent = (datetime.now(tz=timezone.utc) - pub_dt) <= timedelta(hours=48)
                                except ValueError:
                                    recent = False
                                row["has_news"] = recent
                                row["news_headline"] = arts[0].get("title") if recent else None
                            else:
                                row["has_news"] = False
                    if want_short:
                        # Polygon short-interest is an experimental (vX) endpoint — skip
                        # silently if the plan doesn't include it.
                        rs = await client.get(
                            f"{POLYGON_BASE}/stocks/vX/short-interest",
                            params={"ticker": sym, "limit": 1, "apiKey": settings.MASSIVE_API_KEY},
                        )
                        if rs.status_code == 200:
                            si = rs.json().get("results", [])
                            if si:
                                row["short_interest"] = si[0].get("short_interest")
                                row["days_to_cover"]  = si[0].get("days_to_cover")
                except Exception:
                    pass
            await asyncio.gather(*[_enrich_extra(r) for r in results])

        if float_min is not None:
            results = [r for r in results if r.get("float_shares") is not None and r["float_shares"] >= float_min]
        if float_max is not None:
            results = [r for r in results if r.get("float_shares") is not None and r["float_shares"] <= float_max]
        if want_news:
            results = [r for r in results if r.get("has_news")]
        if days_to_cover_min is not None:
            results = [r for r in results if r.get("days_to_cover") is not None and r["days_to_cover"] >= days_to_cover_min]

    # Ensure all results have these keys (null if skipped or fetch failed)
    for r in results:
        r.setdefault("gap_pct", None)
        r.setdefault("dcr", None)
        r.setdefault("wcr", None)
        r.setdefault("ud_20", None)
        r.setdefault("adr_pct", None)
        r.setdefault("hi_52w", None)
        r.setdefault("lo_52w", None)
        r.setdefault("avg_vol_50d", None)
        r.setdefault("avg_dollar_vol_50d", None)
        r.setdefault("spread_pct", None)
        r.setdefault("premarket_change_pct", None)
        r.setdefault("premarket_vol", None)
        r.setdefault("float_shares", None)
        r.setdefault("has_news", None)
        r.setdefault("news_headline", None)
        r.setdefault("short_interest", None)
        r.setdefault("days_to_cover", None)

    # Sort by relative volume descending by default
    results.sort(key=lambda x: x["rel_volume"], reverse=True)
    return results, ma_skipped, dcr_skipped


# ── Endpoints ─────────────────────────────────────────────────────────────────

@router.get("/scan")
async def run_scan(
    symbol_contains:    Optional[str]   = Query(None),
    price_min:          Optional[float] = Query(None),
    price_max:          Optional[float] = Query(None),
    change_pct_min:     Optional[float] = Query(None),
    change_pct_max:     Optional[float] = Query(None),
    rel_volume_min:     Optional[float] = Query(None),
    adr_pct_min:        Optional[float] = Query(None),
    market_cap_tier:    Optional[str]   = Query(None),
    sector:             Optional[str]   = Query(None),
    exchange:           Optional[str]   = Query(None),
    ma_above:           Optional[int]   = Query(None),
    volume_min:         Optional[float] = Query(None),
    gap_pct_min:        Optional[float] = Query(None),
    gap_pct_max:        Optional[float] = Query(None),
    above_vwap:         Optional[bool]  = Query(None),
    dcr_min:            Optional[float] = Query(None),
    dcr_max:            Optional[float] = Query(None),
    wcr_min:            Optional[float] = Query(None),
    near_52w_high_pct:  Optional[float] = Query(None),
    avg_dollar_vol_min: Optional[float] = Query(None),
    ma_below:           Optional[int]   = Query(None),
    universe:           Optional[str]   = Query(None),
    spread_pct_max:     Optional[float] = Query(None),
    premarket_change_min: Optional[float] = Query(None),
    premarket_vol_min:  Optional[float] = Query(None),
    float_min:          Optional[float] = Query(None),
    float_max:          Optional[float] = Query(None),
    has_news:           Optional[bool]  = Query(None),
    days_to_cover_min:  Optional[float] = Query(None),
):
    results, ma_skipped, dcr_skipped = await _run_scan_pipeline(
        symbol_contains=symbol_contains, price_min=price_min, price_max=price_max,
        change_pct_min=change_pct_min, change_pct_max=change_pct_max,
        rel_volume_min=rel_volume_min, adr_pct_min=adr_pct_min,
        market_cap_tier=market_cap_tier, sector=sector, exchange=exchange,
        ma_above=ma_above, volume_min=volume_min, gap_pct_min=gap_pct_min,
        gap_pct_max=gap_pct_max, above_vwap=above_vwap, dcr_min=dcr_min,
        dcr_max=dcr_max, wcr_min=wcr_min, near_52w_high_pct=near_52w_high_pct,
        avg_dollar_vol_min=avg_dollar_vol_min, ma_below=ma_below,
        universe=universe, spread_pct_max=spread_pct_max,
        premarket_change_min=premarket_change_min, premarket_vol_min=premarket_vol_min,
        float_min=float_min, float_max=float_max, has_news=has_news,
        days_to_cover_min=days_to_cover_min,
    )
    # Cap at 500 — serialising thousands of dicts synchronously blocks the event loop
    results = results[:500]
    return {
        "results":     results,
        "count":       len(results),
        "ma_skipped":  ma_skipped,
        "dcr_skipped": dcr_skipped,
    }


@router.get("/scan/movers")
async def scan_movers(
    direction: str = Query("gainers", pattern="^(gainers|losers)$"),
    limit:     int = Query(50, ge=1, le=250),
):
    """Quick preset: today's top gainers/losers from Polygon's prebuilt snapshot."""
    if not settings.MASSIVE_API_KEY:
        raise HTTPException(status_code=503, detail="MASSIVE_API_KEY not configured")
    await _ensure_ref_cache()
    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.get(
            f"{POLYGON_BASE}/v2/snapshot/locale/us/markets/stocks/{direction}",
            params={"apiKey": settings.MASSIVE_API_KEY},
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Polygon movers error: HTTP {resp.status_code}")
    tickers = resp.json().get("tickers", [])

    def _map(t: dict) -> dict:
        day        = t.get("day", {})
        prev       = t.get("prevDay", {})
        price      = day.get("c") or t.get("lastTrade", {}).get("p") or 0.0
        volume     = day.get("v", 0)
        prev_vol   = prev.get("v", 0)
        day_open   = day.get("o", price)
        prev_close = prev.get("c", 0.0)
        ref        = _ref_cache.get(t.get("ticker", ""), {})
        return {
            "symbol":     t.get("ticker", ""),
            "name":       ref.get("name", ""),
            "price":      round(price, 4),
            "change_pct": round(t.get("todaysChangePerc", 0.0), 2),
            "volume":     int(volume),
            "rel_volume": round(volume / prev_vol, 2) if prev_vol > 0 else 0.0,
            "range_pct":  round((day.get("h", price) - day.get("l", price)) / price * 100, 2) if price > 0 else 0.0,
            "gap_pct":    round((day_open - prev_close) / prev_close * 100, 2) if prev_close > 0 else None,
            "vwap":       round(day.get("vw"), 4) if day.get("vw") else None,
            "market_cap": ref.get("market_cap"),
            "cap_tier":   _cap_tier(ref.get("market_cap")),
            "sector":     ref.get("sector", ""),
            "exchange":   ref.get("exchange", ""),
        }

    results = [_map(t) for t in tickers[:limit]]
    return {"results": results, "count": len(results)}


# ── Saved scans (named, reusable filter sets) ─────────────────────────────────

class SavedScanCreate(BaseModel):
    name: str
    filters: dict


def _saved_scan_out(s: SavedScan) -> dict:
    return {
        "id":         str(s.id),
        "name":       s.name,
        "filters":    s.filters,
        "created_at": s.created_at.isoformat() if s.created_at else None,
    }


@router.get("/saved-scans")
async def list_saved_scans(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(SavedScan).order_by(SavedScan.created_at))
    return [_saved_scan_out(s) for s in result.scalars().all()]


@router.post("/saved-scans", status_code=201)
async def create_saved_scan(data: SavedScanCreate, db: AsyncSession = Depends(get_db)):
    scan = SavedScan(name=(data.name or "").strip() or "Untitled", filters=data.filters or {})
    db.add(scan)
    await db.flush()
    await db.refresh(scan)
    return _saved_scan_out(scan)


@router.delete("/saved-scans/{scan_id}", status_code=204)
async def delete_saved_scan(scan_id: UUID, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(SavedScan).where(SavedScan.id == scan_id))
    scan = result.scalar_one_or_none()
    if scan:
        await db.delete(scan)


class AiScanRequest(BaseModel):
    prompt: str


import ast as _ast

# Nodes permitted inside a safe filter expression
_SAFE_NODES = (
    _ast.Expression, _ast.BoolOp, _ast.And, _ast.Or, _ast.UnaryOp, _ast.Not,
    _ast.Compare, _ast.BinOp,
    _ast.Add, _ast.Sub, _ast.Mult, _ast.Div, _ast.Mod,
    _ast.Eq, _ast.NotEq, _ast.Lt, _ast.LtE, _ast.Gt, _ast.GtE,
    _ast.In, _ast.NotIn,
    _ast.USub, _ast.UAdd,
    _ast.Constant, _ast.Name, _ast.Subscript, _ast.Load,
    _ast.List, _ast.Tuple,   # allow list/tuple literals for `in` checks
    _ast.Call,               # abs() only
    _ast.Index,              # Python 3.8 compat
)
_SAFE_NAMES = {"r", "abs", "True", "False", "None"}


def _safe_filter(expr: str, row: dict) -> bool:
    """Evaluate a LLM-generated filter expression against a result row.
    Returns False if the expression is unsafe, invalid, or raises an error."""
    try:
        tree = _ast.parse(expr, mode="eval")
    except SyntaxError:
        return False
    for node in _ast.walk(tree):
        if not isinstance(node, _SAFE_NODES):
            return False
        if isinstance(node, _ast.Name) and node.id not in _SAFE_NAMES:
            return False
        if isinstance(node, _ast.Call):
            if not (isinstance(node.func, _ast.Name) and node.func.id == "abs"):
                return False
    try:
        return bool(eval(  # noqa: S307
            compile(tree, "<expr>", "eval"),
            {"__builtins__": {}, "r": row, "abs": abs},
        ))
    except Exception:
        return False  # None comparisons, missing keys, etc.


def _sse(data: dict) -> str:
    """Format a dict as a Server-Sent Event frame."""
    return f"data: {json.dumps(data)}\n\n"


@router.post("/scan/ai")
async def ai_scan(req: AiScanRequest, request: Request):
    from app.core.ollama import ollama_chat
    from fastapi.responses import StreamingResponse

    # ── Option B: LLM fills a typed filter form — no code generation ─────────
    system_prompt = """You are a stock scanner. Translate the user's query into a JSON filter object.
Output ONLY a JSON object using keys from this list — omit any key you don't need:

FILTER KEYS:
  exchange         – "NASDAQ", "NYSE", or "AMEX"
  market_cap_tier  – "micro", "small", "mid", "large", or "mega"
  sector           – "Technology", "Healthcare", "Financial Services", "Consumer Cyclical",
                     "Consumer Defensive", "Industrials", "Energy", "Basic Materials",
                     "Real Estate", "Utilities", "Communication Services"
  price_min        – minimum stock price (number)
  price_max        – maximum stock price (number)
  change_pct_min   – minimum % change vs yesterday's close  (positive = up, negative = down)
  change_pct_max   – maximum % change vs yesterday's close
  gap_pct_min      – minimum gap % from prev close to today's open (positive = gap up)
  gap_pct_max      – maximum gap % from prev close to today's open (negative = gap down)
  volume_min       – minimum share volume today (number)
  rel_volume_min   – minimum relative volume vs yesterday (1.0 = normal, 2.0 = twice normal)
  above_vwap       – true (price above VWAP) or false (price below VWAP)
  adr_pct_min      – minimum average day range % (volatility)
  dcr_min          – min Day Close Rate 0-100 (where did price close in today's range; 100=high, 0=low)
  dcr_max          – max Day Close Rate 0-100
  near_52w_high_pct – within this many % below the 52-week high (e.g. 5 = within 5%)
  avg_dollar_vol_min – minimum average daily dollar volume
  spread_pct_max   – maximum bid/ask spread % (lower = more liquid; e.g. 0.5)
  premarket_change_min – minimum premarket move % vs prev close (positive = up)
  premarket_vol_min – minimum premarket / accumulated volume (shares)
  float_min        – minimum free float (shares outstanding)
  float_max        – maximum free float in shares (low float = small number, e.g. 20000000)
  has_news         – true to require a news catalyst in the last ~48h
  days_to_cover_min – minimum short-interest days-to-cover (squeeze potential)
  description      – short plain-English summary of what you're scanning for

SEMANTIC RULES:
  "closed green / positive / up"  → change_pct_min: 0.01
  "closed red / negative / down"  → change_pct_max: -0.01
  "closed flat / unchanged"       → change_pct_min: -0.1, change_pct_max: 0.1
  "gapped up X%"                  → gap_pct_min: X
  "gapped down X% / opened down X%" → gap_pct_max: -X
  "high relative volume"          → rel_volume_min: 2
  "above vwap"                    → above_vwap: true
  "closed in top half of range"   → dcr_min: 50
  "closed in bottom half"         → dcr_max: 50
  "near 52-week high"             → near_52w_high_pct: 5
  "low float / small float"       → float_max: 20000000
  "has news / news catalyst"      → has_news: true
  "liquid / tight spread"         → spread_pct_max: 0.3
  "premarket gainers / gapping up premarket" → premarket_change_min: 2
  "short squeeze candidates"      → days_to_cover_min: 5

EXAMPLES:
User: "mid cap NASDAQ stocks that closed green"
Output: {"exchange": "NASDAQ", "market_cap_tier": "mid", "change_pct_min": 0.01, "description": "Mid-cap NASDAQ, closed positive"}

User: "gap up 3% or more but closed negative"
Output: {"gap_pct_min": 3, "change_pct_max": -0.01, "description": "Gapped up 3%+ but closed red"}

User: "opened down 1% or more but closed positive"
Output: {"gap_pct_max": -1, "change_pct_min": 0.01, "description": "Opened down 1%+ but recovered and closed green"}

User: "micro cap NASDAQ stocks with relative volume over 2 above vwap"
Output: {"exchange": "NASDAQ", "market_cap_tier": "micro", "rel_volume_min": 2, "above_vwap": true, "description": "Micro-cap NASDAQ, 2x+ relative volume, above VWAP"}

User: "energy stocks down more than 2%"
Output: {"sector": "Energy", "change_pct_max": -2, "description": "Energy sector down 2%+"}

User: "large cap technology stocks"
Output: {"sector": "Technology", "market_cap_tier": "large", "description": "Large-cap technology stocks"}

User: "stocks that gapped up but sold off to close negative"
Output: {"gap_pct_min": 0.1, "change_pct_max": -0.01, "description": "Gapped up but faded to close red"}

Return ONLY valid JSON. No markdown fences, no explanation."""

    _PARAM_FLOATS = {"price_min", "price_max", "change_pct_min", "change_pct_max",
                     "volume_min", "rel_volume_min", "gap_pct_min", "gap_pct_max",
                     "adr_pct_min", "dcr_min", "dcr_max", "wcr_min", "wcr_max",
                     "near_52w_high_pct", "avg_dollar_vol_min", "spread_pct_max",
                     "premarket_change_min", "premarket_vol_min", "float_min",
                     "float_max", "days_to_cover_min"}
    _PARAM_STRS   = {"sector", "exchange", "market_cap_tier"}
    _PARAM_BOOLS  = {"above_vwap", "has_news"}

    # ── Run the expensive work in a proper asyncio Task so it can be cleanly
    # cancelled with CancelledError (unlike GeneratorExit thrown into the
    # generator, which can leave httpx connections zombie and block the loop).
    queue: asyncio.Queue = asyncio.Queue()

    async def _scan_worker() -> None:
        try:
            await queue.put({"stage": "thinking", "message": "Building filters...", "progress": 8})

            raw_text = await ollama_chat(system=system_prompt, user=req.prompt, json_mode=True)
            raw_text = raw_text.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()

            try:
                parsed = json.loads(raw_text)
            except json.JSONDecodeError as exc:
                await queue.put({"stage": "error", "message": f"AI returned invalid JSON: {exc}. Raw: {raw_text[:200]}"})
                return

            description = parsed.pop("description", "")

            # Build validated pipeline params directly from the flat JSON
            pipeline_params: dict = {}
            for k, v in parsed.items():
                if k in _PARAM_FLOATS:
                    try: pipeline_params[k] = float(v)
                    except (TypeError, ValueError): pass
                elif k in _PARAM_STRS and isinstance(v, str):
                    pipeline_params[k] = v
                elif k in _PARAM_BOOLS and isinstance(v, bool):
                    pipeline_params[k] = v
                # unknown keys are silently ignored

            await queue.put({"stage": "fetching", "message": "Fetching market snapshot...", "progress": 30})

            results, ma_skipped, dcr_skipped = await _run_scan_pipeline(**pipeline_params)

            await queue.put({"stage": "filtering", "message": f"Filtering {len(results)} results...", "progress": 88})

            await queue.put({
                "stage":       "done",
                "progress":    100,
                "results":     results,
                "count":       len(results),
                "filters":     pipeline_params,
                "description": description,
                "ma_skipped":  ma_skipped,
                "dcr_skipped": dcr_skipped,
            })

        except asyncio.CancelledError:
            pass  # client disconnected — exit cleanly, no error frame needed
        except Exception as exc:
            await queue.put({"stage": "error", "message": str(exc)})
        finally:
            await queue.put(None)  # sentinel: tells generator to stop

    task = asyncio.create_task(_scan_worker())

    async def generate():
        # Keep ONE persistent get-task so no orphaned waiters consume queue items.
        # asyncio.shield(queue.get()) called fresh each loop iteration leaves the
        # old queue.get() waiter alive — it steals future items and the generator
        # never sees them.
        get_task: asyncio.Task = asyncio.ensure_future(queue.get())
        try:
            while True:
                if await request.is_disconnected():
                    get_task.cancel()
                    task.cancel()
                    return
                done, _ = await asyncio.wait({get_task}, timeout=1.0)
                if not done:
                    continue  # nothing yet — loop back and check disconnect
                item = get_task.result()
                if item is None:
                    return    # sentinel — worker finished cleanly
                yield _sse(item)
                get_task = asyncio.ensure_future(queue.get())  # arm next get
        finally:
            get_task.cancel()
            if not task.done():
                task.cancel()

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control":    "no-cache",
            "X-Accel-Buffering": "no",   # tells nginx not to buffer SSE
        },
    )


@router.get("/candles/{symbol}")
async def get_research_candles(
    symbol:    str,
    frequency: str = Query("daily", pattern="^(1s|5s|15s|30s|1min|5min|15min|1H|4H|daily|weekly)$"),
    from_date: str = Query(...),
    to_date:   str = Query(...),
    db:        AsyncSession = Depends(get_db),
):
    """Three-source candle assembly: Polygon authoritative history + Alpaca real-time
    IEX gap-fill (intraday). Gap bars carry ``provisional: true``. Falls back to
    Polygon-only when Alpaca isn't configured. Response shape is unchanged."""
    return await candle_assembler.assemble(symbol, frequency, from_date, to_date, db=db)


# ── Stock detail cache (5-min TTL) ────────────────────────────────────────────
_stock_cache: dict[str, dict] = {}
_stock_cache_ts: dict[str, float] = {}
_STOCK_TTL = 300  # 5 minutes

# ── Financials cache (24-hour TTL) ────────────────────────────────────────────
_fin_cache: dict[str, dict] = {}
_fin_cache_ts: dict[str, float] = {}
_FIN_TTL = 86_400


@router.get("/stock/{symbol}")
async def get_stock_detail(symbol: str):
    """Return combined company info + price/volume + momentum for the detail panel."""
    if not settings.MASSIVE_API_KEY:
        raise HTTPException(status_code=503, detail="MASSIVE_API_KEY not configured")

    sym = symbol.upper()
    now = time.time()
    if sym in _stock_cache and (now - _stock_cache_ts.get(sym, 0)) < _STOCK_TTL:
        return _stock_cache[sym]

    to_date = datetime.now(tz=timezone.utc).strftime("%Y-%m-%d")
    from_date_200 = (datetime.now(tz=timezone.utc) - timedelta(days=300)).strftime("%Y-%m-%d")
    from_date_1y = (datetime.now(tz=timezone.utc) - timedelta(days=375)).strftime("%Y-%m-%d")

    async with httpx.AsyncClient(timeout=30) as client:
        ticker_resp, snap_resp, bars_resp, fin_resp = await asyncio.gather(
            client.get(f"{POLYGON_BASE}/v3/reference/tickers/{sym}",
                       params={"apiKey": settings.MASSIVE_API_KEY}),
            client.get(f"{POLYGON_BASE}/v2/snapshot/locale/us/markets/stocks/tickers/{sym}",
                       params={"apiKey": settings.MASSIVE_API_KEY}),
            client.get(f"{POLYGON_BASE}/v2/aggs/ticker/{sym}/range/1/day/{from_date_1y}/{to_date}",
                       params={"adjusted": "true", "sort": "asc", "limit": 300,
                               "apiKey": settings.MASSIVE_API_KEY}),
            client.get(f"{POLYGON_BASE}/vX/reference/financials",
                       params={"ticker": sym, "timeframe": "quarterly", "limit": 4,
                               "sort": "period_of_report_date", "order": "desc",
                               "apiKey": settings.MASSIVE_API_KEY}),
        )

    # ── Ticker details ────────────────────────────────────────────────────────
    tref = ticker_resp.json().get("results", {}) if ticker_resp.status_code == 200 else {}
    market_cap = tref.get("market_cap")
    shares_out = tref.get("weighted_shares_outstanding") or tref.get("share_class_shares_outstanding")
    # ETFs/funds have no SIC code → fall back to the asset type so the Sector field
    # isn't blank (the fund's name conveys the actual sector it tracks).
    sector = tref.get("sic_description") or {
        "ETF": "ETF", "ETN": "ETN", "ETV": "ETF", "FUND": "Fund",
    }.get(tref.get("type", ""), "")
    description = tref.get("description", "")
    homepage = tref.get("homepage_url", "")
    primary_exchange = tref.get("primary_exchange", "")
    name = tref.get("name", "")
    branding = tref.get("branding", {})

    # ── Snapshot ──────────────────────────────────────────────────────────────
    snap = snap_resp.json().get("ticker", {}) if snap_resp.status_code == 200 else {}
    day = snap.get("day", {})
    prev = snap.get("prevDay", {})
    price = day.get("c") or snap.get("lastTrade", {}).get("p") or 0.0
    change_pct_today = snap.get("todaysChangePerc", 0.0)
    volume = int(day.get("v", 0))
    prev_vol = prev.get("v", 0)
    rv_20d = round(volume / prev_vol, 2) if prev_vol > 0 else None

    # ── Daily bars ────────────────────────────────────────────────────────────
    bars = bars_resp.json().get("results", []) if bars_resp.status_code == 200 else []
    closes = [b["c"] for b in bars]
    highs = [b["h"] for b in bars]
    vols = [b["v"] for b in bars]

    hi_52w = max(highs[-252:]) if len(highs) >= 10 else None
    lo_52w = min(b["l"] for b in bars[-252:]) if len(bars) >= 10 else None
    avg_vol_50d = round(sum(vols[-50:]) / min(50, len(vols))) if vols else None
    avg_dollar_vol_50d = (
        round(sum(b["v"] * b["c"] for b in bars[-50:]) / min(50, len(bars)))
        if bars else None
    )

    # ADR% 20d
    adr_20d = None
    if len(bars) >= 5:
        b20 = bars[-20:]
        adr_20d = round(
            sum((b["h"] - b["l"]) / b["c"] * 100 for b in b20 if b["c"] > 0) / len(b20), 2
        )

    # U/D 20d
    ud_20 = None
    if len(bars) >= 5:
        b20 = bars[-20:]
        up = sum(1 for b in b20 if b["c"] > b["o"])
        dn = len(b20) - up
        ud_20 = round(up / dn, 2) if dn > 0 else None

    # DCR / WCR
    dcr = wcr = None
    if len(bars) >= 5:
        b20 = bars[-20:]
        n = len(b20)
        dcr = round(sum(1 for b in b20 if b["c"] > b["o"]) / n * 100)
        wcr = round(sum(1 for b in b20 if b["c"] > (b["h"] + b["l"]) / 2) / n * 100)

    # RS: % return over 1M (20 bars), 3M (60 bars), 12M (252 bars)
    def _rs(n_bars: int) -> Optional[float]:
        if len(closes) < n_bars + 1:
            return None
        old = closes[-(n_bars + 1)]
        return round((closes[-1] / old - 1) * 100, 1) if old > 0 else None

    rs_1m  = _rs(20)
    rs_3m  = _rs(60)
    rs_12m = _rs(252)

    # Weinstein Stage
    weinstein_stage = None
    if len(closes) >= 160:
        ma150 = sum(closes[-150:]) / 150
        ma150_prev = sum(closes[-160:-10]) / 150
        p = closes[-1]
        if p > ma150 and ma150 > ma150_prev:
            weinstein_stage = 2
        elif p < ma150 and ma150 < ma150_prev:
            weinstein_stage = 4
        elif p > ma150:
            weinstein_stage = 3
        else:
            weinstein_stage = 1

    # % change - yesterday vs day before
    chg_yesterday = None
    if len(closes) >= 2 and closes[-2] > 0:
        chg_yesterday = round((closes[-1] / closes[-2] - 1) * 100, 2)

    # % change this week (Mon open to today)
    chg_week = None
    if len(bars) >= 5:
        week_start = bars[-5]["o"]
        if week_start > 0:
            chg_week = round((closes[-1] / week_start - 1) * 100, 2)

    # Next earnings estimate: last filing date + ~91 days (suppress if date already passed)
    next_earnings_date = None
    if fin_resp.status_code == 200:
        fin_raw = fin_resp.json().get("results", [])
        if fin_raw:
            last_filing = fin_raw[0].get("filing_date") or fin_raw[0].get("end_date")
            if last_filing:
                try:
                    est = datetime.fromisoformat(last_filing) + timedelta(days=91)
                    # Only show if the estimate is in the future
                    if est.date() >= datetime.now(tz=timezone.utc).date():
                        next_earnings_date = est.strftime("%Y-%m-%d")
                except Exception:
                    pass

    result = {
        # Company Info
        "symbol":          sym,
        "name":            name,
        "sector":          sector,
        "description":     description,
        "homepage":        homepage,
        "exchange":        primary_exchange,
        "market_cap":      market_cap,
        "shares_out":      shares_out,
        "logo_url":        branding.get("icon_url"),
        # Price & Volume
        "price":           round(price, 2) if price else None,
        "change_pct_today": round(change_pct_today, 2),
        "chg_yesterday":   chg_yesterday,
        "chg_week":        chg_week,
        "volume":          volume,
        "rv_20d":          rv_20d,
        "avg_vol_50d":     avg_vol_50d,
        "avg_dollar_vol_50d": avg_dollar_vol_50d,
        "hi_52w":          round(hi_52w, 2) if hi_52w else None,
        "lo_52w":          round(lo_52w, 2) if lo_52w else None,
        "adr_20d":         adr_20d,
        "ud_20":           ud_20,
        "dcr":             dcr,
        "wcr":             wcr,
        # Momentum
        "rs_1m":             rs_1m,
        "rs_3m":             rs_3m,
        "rs_12m":            rs_12m,
        "weinstein_stage":   weinstein_stage,
        "next_earnings_date": next_earnings_date,
    }

    _stock_cache[sym] = result
    _stock_cache_ts[sym] = now
    return result


@router.get("/financials/{symbol}")
async def get_financials(symbol: str):
    """Return last 8 quarters of EPS + Revenue from Polygon financials."""
    if not settings.MASSIVE_API_KEY:
        raise HTTPException(status_code=503, detail="MASSIVE_API_KEY not configured")

    sym = symbol.upper()
    now = time.time()
    if sym in _fin_cache and (now - _fin_cache_ts.get(sym, 0)) < _FIN_TTL:
        return _fin_cache[sym]

    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.get(
            f"{POLYGON_BASE}/vX/reference/financials",
            params={
                "ticker": sym,
                "timeframe": "quarterly",
                "limit": 12,
                "sort": "period_of_report_date",
                "order": "desc",
                "apiKey": settings.MASSIVE_API_KEY,
            },
        )

    if resp.status_code != 200:
        return {"symbol": sym, "quarters": []}

    raw = resp.json().get("results", [])
    quarters = []
    for item in raw:
        fi = item.get("financials", {})
        inc = fi.get("income_statement", {})
        period = item.get("start_date", "")
        # Use end_date for the label — more accurate since some fiscal quarters
        # start in the prior calendar quarter (e.g. Apple Q1 starts late Sep)
        label_date = item.get("end_date") or period
        try:
            dt = datetime.fromisoformat(label_date)
            label = f"Q{(dt.month - 1) // 3 + 1} {dt.year}"
        except Exception:
            label = label_date

        eps_obj = inc.get("basic_earnings_per_share") or inc.get("diluted_earnings_per_share") or {}
        rev_obj = inc.get("revenues") or {}

        quarters.append({
            "label":   label,
            "period":  period,
            "eps":     eps_obj.get("value"),
            "revenue": rev_obj.get("value"),
        })

    # API returns desc; reverse to ascending so YoY index math (i-4) works correctly
    quarters.reverse()

    # Compute YoY % change (same quarter prior year = 4 quarters back)
    for i, q in enumerate(quarters):
        prior_idx = i - 4
        if prior_idx >= 0:
            prior = quarters[prior_idx]
            if q["eps"] is not None and prior["eps"] and prior["eps"] != 0:
                q["eps_yoy"] = round((q["eps"] / prior["eps"] - 1) * 100, 1)
            else:
                q["eps_yoy"] = None
            if q["revenue"] is not None and prior["revenue"] and prior["revenue"] != 0:
                q["rev_yoy"] = round((q["revenue"] / prior["revenue"] - 1) * 100, 1)
            else:
                q["rev_yoy"] = None
        else:
            q["eps_yoy"] = None
            q["rev_yoy"] = None

    result = {"symbol": sym, "quarters": quarters[-8:]}  # last 8 quarters
    _fin_cache[sym] = result
    _fin_cache_ts[sym] = now
    return result


# ── Earnings cache (24-hour TTL) ──────────────────────────────────────────────
_earn_cache: dict[str, dict] = {}
_earn_cache_ts: dict[str, float] = {}
_EARN_TTL = 86_400


@router.get("/earnings/{symbol}")
async def get_earnings(symbol: str):
    """Return historical earnings dates derived from Polygon financials for chart markers."""
    if not settings.MASSIVE_API_KEY:
        raise HTTPException(status_code=503, detail="MASSIVE_API_KEY not configured")

    sym = symbol.upper()
    now = time.time()
    if sym in _earn_cache and (now - _earn_cache_ts.get(sym, 0)) < _EARN_TTL:
        return _earn_cache[sym]

    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.get(
            f"{POLYGON_BASE}/vX/reference/financials",
            params={
                "ticker": sym,
                "timeframe": "quarterly",
                "limit": 16,
                "sort": "period_of_report_date",
                "order": "desc",
                "apiKey": settings.MASSIVE_API_KEY,
            },
        )

    if resp.status_code != 200:
        return {"symbol": sym, "earnings": [], "next_earnings_date": None}

    raw = resp.json().get("results", [])  # newest first (desc)

    # Build list ascending (oldest first) for YoY beat comparison
    items = []
    for r in raw:
        date = r.get("filing_date") or r.get("end_date") or r.get("start_date")
        if not date:
            continue
        fi = r.get("financials", {})
        inc = fi.get("income_statement", {})
        eps_obj = inc.get("basic_earnings_per_share") or inc.get("diluted_earnings_per_share") or {}
        eps_val = eps_obj.get("value")
        items.append({"date": date, "eps": eps_val})

    items.reverse()  # now oldest first

    earnings = []
    for i, item in enumerate(items):
        # YoY beat: compare to same quarter 4 periods back
        prior_idx = i - 4
        beat: Optional[bool] = None
        if prior_idx >= 0 and item["eps"] is not None and items[prior_idx]["eps"] is not None:
            beat = item["eps"] >= items[prior_idx]["eps"]
        earnings.append({
            "date": item["date"],
            "eps_actual": item["eps"],
            "eps_estimate": None,
            "beat": beat,
        })

    # Estimate next earnings: most recent filing + ~91 days
    next_earnings_date = None
    if earnings:
        last = earnings[-1]["date"]
        try:
            next_dt = datetime.fromisoformat(last) + timedelta(days=91)
            next_earnings_date = next_dt.strftime("%Y-%m-%d")
        except Exception:
            pass

    result = {"symbol": sym, "earnings": earnings, "next_earnings_date": next_earnings_date}
    _earn_cache[sym] = result
    _earn_cache_ts[sym] = now
    return result


# ── Drawing CRUD ──────────────────────────────────────────────────────────────

def _drawing_dict(row: ResearchDrawing) -> dict:
    return {
        "id":           str(row.id),
        "symbol":       row.symbol,
        "type":         row.type,
        "price1":       row.price1,
        "price2":       row.price2,
        "time1":        row.time1,
        "time2":        row.time2,
        "color":        row.color,
        "line_width":   row.line_width,
        "extend_left":  row.extend_left,
        "extend_right": row.extend_right,
        "text":         row.text,
        "created_at":   row.created_at.isoformat() if row.created_at else None,
    }


@router.get("/drawings/{symbol}")
async def get_drawings(symbol: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(ResearchDrawing)
        .where(ResearchDrawing.symbol == symbol.upper())
        .order_by(ResearchDrawing.created_at)
    )
    return [_drawing_dict(r) for r in result.scalars().all()]


class DrawingUpsert(BaseModel):
    id:           Optional[str]   = None
    type:         str
    price1:       Optional[float] = None
    price2:       Optional[float] = None
    time1:        Optional[int]   = None
    time2:        Optional[int]   = None
    color:        str             = '#D85A30'
    line_width:   int             = 1
    extend_left:  bool            = False
    extend_right: bool            = True
    text:         Optional[str]   = None


@router.post("/drawings/{symbol}")
async def upsert_drawing(symbol: str, data: DrawingUpsert, db: AsyncSession = Depends(get_db)):
    sym = symbol.upper()

    if data.id:
        result = await db.execute(
            select(ResearchDrawing).where(
                ResearchDrawing.id == UUID(data.id),
                ResearchDrawing.symbol == sym,
            )
        )
        row = result.scalar_one_or_none()
        if row:
            for field in ("type", "price1", "price2", "time1", "time2",
                          "color", "line_width", "extend_left", "extend_right", "text"):
                setattr(row, field, getattr(data, field))
            row.updated_at = datetime.now(timezone.utc)
            await db.commit()
            await db.refresh(row)
            return _drawing_dict(row)

    # Insert new (either no id provided or id not found)
    # Use the client-provided UUID if present so the client can track the record
    # without a round-trip id replacement.
    row = ResearchDrawing(
        id=UUID(data.id) if data.id else uuid4(),
        symbol=sym,
        type=data.type,
        price1=data.price1,
        price2=data.price2,
        time1=data.time1,
        time2=data.time2,
        color=data.color,
        line_width=data.line_width,
        extend_left=data.extend_left,
        extend_right=data.extend_right,
        text=data.text,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _drawing_dict(row)


@router.delete("/drawings/{symbol}/{drawing_id}", status_code=204)
async def delete_drawing(symbol: str, drawing_id: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(ResearchDrawing).where(
            ResearchDrawing.id == UUID(drawing_id),
            ResearchDrawing.symbol == symbol.upper(),
        )
    )
    row = result.scalar_one_or_none()
    if row:
        await db.delete(row)
        await db.commit()


# ── Theme Tracker ─────────────────────────────────────────────────────────────

THEME_GROUPS = [
    # Broad sectors
    {"symbol": "XLK",  "name": "Technology"},
    {"symbol": "XLF",  "name": "Financials"},
    {"symbol": "XLV",  "name": "Healthcare"},
    {"symbol": "XLE",  "name": "Energy"},
    {"symbol": "XLI",  "name": "Industrials"},
    {"symbol": "XLY",  "name": "Consumer Discretionary"},
    {"symbol": "XLP",  "name": "Consumer Staples"},
    {"symbol": "XLB",  "name": "Materials"},
    {"symbol": "XLC",  "name": "Communication Services"},
    {"symbol": "XLRE", "name": "Real Estate"},
    {"symbol": "XLU",  "name": "Utilities"},
    # Sub-sectors
    {"symbol": "SMH",  "name": "Semiconductors"},
    {"symbol": "IGV",  "name": "Software"},
    {"symbol": "HACK", "name": "Cybersecurity"},
    {"symbol": "ROBO", "name": "Robotics & AI"},
    {"symbol": "XBI",  "name": "Biotech"},
    {"symbol": "IHI",  "name": "Medical Devices"},
    {"symbol": "XOP",  "name": "Oil & Gas E&P"},
    {"symbol": "OIH",  "name": "Oil Services"},
    {"symbol": "GDX",  "name": "Gold Miners"},
    {"symbol": "COPX", "name": "Copper Miners"},
    {"symbol": "XME",  "name": "Metals & Mining"},
    {"symbol": "JETS", "name": "Airlines"},
    {"symbol": "ITA",  "name": "Aerospace & Defense"},
    {"symbol": "KRE",  "name": "Regional Banks"},
    {"symbol": "IAI",  "name": "Broker-Dealers"},
    {"symbol": "IYT",  "name": "Transportation"},
    {"symbol": "XRT",  "name": "Retail"},
    {"symbol": "ITB",  "name": "Homebuilders"},
    {"symbol": "ARKK", "name": "Innovation"},
]

INDEX_SYMBOLS = {
    "SPY": "S&P 500",
    "QQQ": "NASDAQ",
    "DIA": "DOW",
    "IWM": "RUSSELL",
}

_theme_cache: dict = {}
_theme_cache_at: float = 0.0
_THEME_TTL = 900  # 15 minutes

# Top constituent tickers per ETF (US-listed)
ETF_HOLDINGS: dict[str, list[str]] = {
    "XLK":  ["MSFT","AAPL","NVDA","AVGO","ORCL","CRM","AMD","QCOM","TXN","AMAT","PANW","ADI","MU","KLAC","LRCX","CDNS","SNPS","CSCO","IBM","HPQ"],
    "XLF":  ["JPM","V","MA","BAC","WFC","GS","MS","AXP","SCHW","BLK","PNC","USB","TFC","COF","CB","MMC","AON","MET","PRU","AIG"],
    "XLV":  ["LLY","UNH","JNJ","ABBV","MRK","ABT","TMO","DHR","ISRG","BSX","SYK","ELV","CI","CVS","AMGN","REGN","VRTX","ZTS","IDXX","A"],
    "XLE":  ["XOM","CVX","COP","EOG","SLB","MPC","PSX","VLO","OXY","BKR","HAL","DVN","HES","APA","FANG","MRO","CTRA","EQT","RRC","KMI"],
    "XLI":  ["GE","CAT","RTX","HON","UNP","UPS","ETN","DE","WM","LMT","BA","GD","NSC","EMR","PH","CARR","OTIS","ROK","IR","PWR"],
    "XLY":  ["AMZN","TSLA","HD","MCD","NKE","LOW","SBUX","TJX","BKNG","CMG","ORLY","AZO","DHI","LEN","GM","F","YUM","HLT","MAR","RCL"],
    "XLP":  ["PG","KO","PEP","COST","WMT","PM","MO","MDLZ","CL","GIS","KMB","SYY","STZ","HSY","KHC","CAG","HRL","CPB","SJM","K"],
    "XLB":  ["LIN","SHW","APD","ECL","NEM","FCX","NUE","VMC","MLM","ALB","PPG","IP","CF","MOS","CTVA","DD","DOW","EMN","CE","RPM"],
    "XLC":  ["META","GOOGL","NFLX","DIS","CMCSA","T","VZ","EA","TTWO","WBD","PARA","TMUS","FOXA","OMC","IPG","MTCH","PINS","SNAP","ZM","LBRDK"],
    "XLRE": ["PLD","AMT","EQIX","CCI","PSA","O","WELL","DLR","AVB","EQR","SPG","VTR","BXP","ARE","MAA","UDR","EXR","INVH","REXR","TRNO"],
    "XLU":  ["NEE","SO","DUK","SRE","AEP","PCG","EXC","XEL","WEC","PPL","AES","FE","ES","AWK","CMS","DTE","CNP","NI","ETR","EVRG"],
    "SMH":  ["NVDA","TSM","AVGO","ASML","QCOM","AMD","TXN","AMAT","KLAC","LRCX","ADI","MU","MRVL","INTC","ON","MCHP","TER","ENTG","MPWR","WOLF"],
    "IGV":  ["MSFT","ORCL","CRM","ADBE","NOW","INTU","PANW","SNPS","CDNS","WDAY","ZS","CRWD","TEAM","FTNT","DDOG","HUBS","MDB","GTLB","BILL","MANH"],
    "HACK": ["CRWD","PANW","ZS","FTNT","CYBR","S","QLYS","TENB","OKTA","NET","VRNT","RPD","CWAN","LDOS","SAIC","BAH","CACI","AVAV"],
    "ROBO": ["NVDA","ISRG","TER","BRKS","ZBRA","CGNX","RRX","OMCL","AZTA","IRBT","SSYS","DDD","NNDM","MVIS","RCAT","ACMR","FARO","RMBS","MTLS"],
    "XBI":  ["MRNA","BNTX","REGN","VRTX","BIIB","ILMN","ALNY","BMRN","EXEL","HALO","IONS","RARE","RGEN","SRPT","SMMT","PTGX","ACAD","FOLD","KRYS","ADMA"],
    "IHI":  ["MDT","ABT","BSX","SYK","EW","ISRG","ZBH","BDX","HOLX","TFX","NVST","INSP","SWAV","ITGR","GMED","MMSI","NVCR","IART","ICUI","LMAT"],
    "XOP":  ["EOG","DVN","FANG","OXY","APA","MRO","COP","EQT","RRC","AR","CTRA","SM","CNX","MTDR","PTEN","HP","KOS","VTLE","CHRD","CRGY"],
    "OIH":  ["SLB","HAL","BKR","FTI","NOV","PTEN","HP","RES","PUMP","LBRT","NINE","SOI","DNOW","NR","RPC","WHD","OIS","VTOL","NESR"],
    "GDX":  ["NEM","GOLD","AEM","AGI","WPM","KGC","AU","IAG","OR","BTG","ELD","PAAS","MAG","NGD","CDE","HL","EXK","SAND"],
    "COPX": ["FCX","SCCO","TECK","MP","CLF","AA","NUE","STLD","CMC","ATI","ERO","HBM"],
    "XME":  ["NUE","STLD","CMC","FCX","MP","CLF","AA","ATI","CRS","HAYN","CENX","HL","SCCO","X","ZEUS","CSTM"],
    "JETS": ["DAL","AAL","UAL","LUV","ALK","JBLU","ULCC","HA","RYAAY","CPA","SKYW","MESA","GOL","VLRS","AZUL"],
    "ITA":  ["RTX","LMT","BA","NOC","GD","LHX","HII","KTOS","AXON","BWXT","HEI","MOOG","TXT","DCO","WWD","LDOS","SAIC","BAH","CACI","AVAV"],
    "KRE":  ["USB","TFC","PNC","RF","HBAN","FITB","CFG","MTB","NTRS","ZION","CMA","WAL","WTFC","BOH","EWBC","IBOC","SBCF","HOPE","TBK","FFIN"],
    "IAI":  ["GS","MS","SCHW","BLK","AMP","RJF","SF","EVR","LAZ","MC","HLI","PJT","MKTX","LPLA","IBKR","VIRT","HOOD","COIN","FUTU"],
    "IYT":  ["UPS","FDX","UNP","CSX","NSC","JBHT","ODFL","SAIA","XPO","CHRW","EXPD","ECHO","HUBG","MRTN","WERN","ARCB","CVLG","HTLD","GXO","RXO"],
    "XRT":  ["WMT","AMZN","COST","HD","TGT","LOW","BURL","TJX","ROST","M","JWN","KSS","ANF","FIVE","BOOT","COLM","CATO","PVH","RL","TPR"],
    "ITB":  ["DHI","LEN","NVR","PHM","TOL","MDC","MHO","LGIH","SKY","CVCO","BLD","BLDR","OC","IBP","BECN","PGTI","AZEK","TREX","DOOR","FBHS"],
    "ARKK": ["TSLA","ROKU","COIN","SHOP","SQ","TWLO","PATH","EXAS","CRSP","BEAM","EDIT","PACB","NTLA","RGEN","PSTG","TDOC","VEEV","SEER"],
}

_holdings_cache: dict[str, dict] = {}
_holdings_cache_at: dict[str, float] = {}


def _pct_change(current: Optional[float], ref: Optional[float]) -> Optional[float]:
    if not current or not ref:
        return None
    return round((current / ref - 1) * 100, 2)


@router.get("/theme-tracker")
async def get_theme_tracker():
    global _theme_cache, _theme_cache_at

    if not settings.MASSIVE_API_KEY:
        raise HTTPException(status_code=503, detail="MASSIVE_API_KEY not configured")

    now = time.time()
    if _theme_cache and (now - _theme_cache_at) < _THEME_TTL:
        return _theme_cache

    # Collect all symbols
    group_syms = [g["symbol"] for g in THEME_GROUPS]
    index_syms = list(INDEX_SYMBOLS.keys())
    all_syms = group_syms + index_syms
    tickers_param = ",".join(all_syms)

    # Single snapshot call for all symbols
    async with httpx.AsyncClient(timeout=30) as client:
        snap_resp = await client.get(
            f"{POLYGON_BASE}/v2/snapshot/locale/us/markets/stocks/tickers",
            params={"tickers": tickers_param, "apiKey": settings.MASSIVE_API_KEY},
        )

    if snap_resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Polygon snapshot error: HTTP {snap_resp.status_code}")

    snap_map: dict[str, dict] = {}
    for t in snap_resp.json().get("tickers", []):
        snap_map[t["ticker"]] = t

    # Reference dates
    utc_now = datetime.now(tz=timezone.utc)
    ref_1w  = utc_now - timedelta(days=7)
    ref_1m  = utc_now - timedelta(days=30)
    ref_3m  = utc_now - timedelta(days=91)
    ref_ytd = utc_now.replace(month=1, day=1, hour=0, minute=0, second=0, microsecond=0)

    from_date = (utc_now - timedelta(days=400)).strftime("%Y-%m-%d")
    to_date   = utc_now.strftime("%Y-%m-%d")

    # Fetch daily aggs for all symbols in parallel
    async def _fetch_aggs(sym: str, client: httpx.AsyncClient) -> tuple[str, list]:
        try:
            resp = await client.get(
                f"{POLYGON_BASE}/v2/aggs/ticker/{sym}/range/1/day/{from_date}/{to_date}",
                params={"adjusted": "true", "sort": "asc", "limit": 400,
                        "apiKey": settings.MASSIVE_API_KEY},
            )
            if resp.status_code == 200:
                return sym, resp.json().get("results", [])
        except Exception:
            pass
        return sym, []

    async with httpx.AsyncClient(timeout=60) as client:
        results = await asyncio.gather(*[_fetch_aggs(sym, client) for sym in all_syms])

    aggs_map: dict[str, list] = dict(results)

    def _find_ref_bar(bars: list, ref_dt: datetime) -> Optional[float]:
        """Return close of last bar whose date is at or before ref_dt."""
        ref_ts = ref_dt.timestamp() * 1000  # Polygon timestamps in ms
        best = None
        for bar in bars:
            if bar["t"] <= ref_ts:
                best = bar["c"]
            else:
                break
        return best

    def _build_row(sym: str, name: str) -> dict:
        snap = snap_map.get(sym, {})
        day  = snap.get("day", {})
        today_pct = snap.get("todaysChangePerc")
        current_price = day.get("c") or snap.get("lastTrade", {}).get("p")

        bars = aggs_map.get(sym, [])

        week1 = _pct_change(current_price, _find_ref_bar(bars, ref_1w))
        month1 = _pct_change(current_price, _find_ref_bar(bars, ref_1m))
        month3 = _pct_change(current_price, _find_ref_bar(bars, ref_3m))
        ytd    = _pct_change(current_price, _find_ref_bar(bars, ref_ytd))

        return {
            "symbol": sym,
            "name":   name,
            "today":  round(today_pct, 2) if today_pct is not None else None,
            "week1":  week1,
            "month1": month1,
            "month3": month3,
            "ytd":    ytd,
        }

    groups  = [_build_row(g["symbol"], g["name"]) for g in THEME_GROUPS]
    indices = [
        {**_build_row(sym, label), "label": label}
        for sym, label in INDEX_SYMBOLS.items()
    ]

    _theme_cache = {"groups": groups, "indices": indices}
    _theme_cache_at = now
    return _theme_cache


@router.get("/theme-tracker/{symbol}/holdings")
async def get_theme_holdings(symbol: str):
    symbol = symbol.upper()
    tickers = ETF_HOLDINGS.get(symbol)
    if not tickers:
        raise HTTPException(status_code=404, detail=f"No holdings data for {symbol}")

    if not settings.MASSIVE_API_KEY:
        raise HTTPException(status_code=503, detail="MASSIVE_API_KEY not configured")

    global _holdings_cache, _holdings_cache_at
    now = time.time()
    if symbol in _holdings_cache and (now - _holdings_cache_at.get(symbol, 0)) < 300:
        return _holdings_cache[symbol]

    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.get(
            f"{POLYGON_BASE}/v2/snapshot/locale/us/markets/stocks/tickers",
            params={"tickers": ",".join(tickers), "apiKey": settings.MASSIVE_API_KEY},
        )

    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Polygon snapshot error: HTTP {resp.status_code}")

    rows = []
    for t in resp.json().get("tickers", []):
        day  = t.get("day", {})
        prev = t.get("prevDay", {})

        # Dollar volume: today's vol × vwap; fall back to prev day
        vol   = day.get("v") or 0
        vwap  = day.get("vw") or day.get("c") or prev.get("c") or 0
        dollar_vol = round(vol * vwap)

        # ADR: (high − low) / close
        h = day.get("h") or prev.get("h") or 0
        lo = day.get("l") or prev.get("l") or 0
        c  = day.get("c") or prev.get("c") or 0
        adr = round((h - lo) / c * 100, 1) if c else None

        today_pct = t.get("todaysChangePerc")

        rows.append({
            "symbol":     t["ticker"],
            "dollar_vol": dollar_vol,
            "adr":        adr,
            "today":      round(today_pct, 2) if today_pct is not None else None,
        })

    # Sort by today desc by default
    rows.sort(key=lambda r: (r["today"] is None, -(r["today"] or 0)))

    result = {"symbol": symbol, "holdings": rows, "count": len(rows)}
    _holdings_cache[symbol] = result
    _holdings_cache_at[symbol] = now
    return result
