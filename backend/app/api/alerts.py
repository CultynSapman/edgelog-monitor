"""Price alerts — LLM generation from watchlist notes, CRUD, and a test push.

Generated alerts auto-activate; they're editable/disable-able afterward. A background
evaluator (services/alert_evaluator.py) checks them against live quotes and pushes.
"""
from __future__ import annotations

import json
import logging
from datetime import date as date_cls
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_token
from app.core.database import get_db
from app.core.ollama import ollama_chat
from app.models.price_alert import PriceAlert
from app.models.watchlist import WatchlistItem
from app.services import gaps, indicators, monitor, notifier, provider_router

logger = logging.getLogger(__name__)

router = APIRouter(dependencies=[Depends(require_token)])

# Sentinel: an endpoint should fall through to its local implementation (push not enabled).
_LOCAL = object()


async def _relay_or_local(method: str, path: str, db: AsyncSession, *, json=None, params=None):
    """Forward to the configured monitor server when push is enabled, else return _LOCAL."""
    cfg = await monitor.get_config(db)
    if not cfg["enabled"]:
        return _LOCAL
    return await monitor.relay(method, path, cfg, json=json, params=params)

_OPERATORS = {"above", "below", "touch"}
_PRICE_OPERATORS = {"above", "below"}
_INDICATORS = {"ema", "sma", "vwap"}
_TIMEFRAMES = {"daily", "intraday"}

_SYSTEM_PROMPT = (
    "You convert a trader's watchlist notes into alert rules.\n"
    "Return ONLY JSON: {\"alerts\": [ ... ]} — no markdown, no prose.\n"
    "\n"
    "An alert is ONE of these shapes:\n"
    '  PRICE:     {"symbol":"AAPL","target":"price","operator":"above"|"below","threshold":320.0,"reason":"..."}\n'
    '  INDICATOR: {"symbol":"AAPL","target":"indicator","indicator":"ema"|"sma"|"vwap","period":20,"timeframe":"daily"|"intraday","operator":"touch"|"above"|"below","reason":"..."}\n'
    '  GAP:       {"symbol":"AAPL","target":"gap","gap_kind":"support"|"resistance","reason":"..."}\n'
    '  SEQUENCE:  {"symbol":"AAPL","type":"sequence","stages":[<cond>,<cond>],"reason":"..."}\n'
    '  AND:       {"symbol":"AAPL","type":"and","stages":[<cond>,<cond>],"reason":"..."}\n'
    "  (each <cond> is a PRICE, INDICATOR, or GAP object WITHOUT the symbol/reason keys.)\n"
    "\n"
    "CRITICAL — multi-step notes:\n"
    "If ONE note describes steps connected by \"then / after / once / and then / followed by\", output ONE alert\n"
    "with type \"sequence\" containing the steps IN ORDER. NEVER split a multi-step note into separate alerts.\n"
    "If a note joins conditions with \"and / while\" (both true at once), use type \"and\".\n"
    "\n"
    "Field rules:\n"
    "- indicator: \"ema\" for EMA; \"sma\" for SMA/MA/moving average; \"vwap\" for VWAP.\n"
    "- period: the number in the note (\"20 ema\" → 20). EMA/SMA REQUIRE a period; if none, omit that condition. VWAP needs no period.\n"
    "- timeframe: \"daily\" unless the note says intraday; VWAP is always intraday.\n"
    "- operator: \"touch\" for reaches/tests/pulls back to; \"above\" for reclaims/breaks above/breakout; \"below\" for loses/breaks below.\n"
    "- IMPORTANT: \"touch\" ALWAYS uses target \"indicator\" with an indicator + period (you touch a moving level like an EMA/SMA/VWAP — NEVER target \"price\"). \"touches the 20 EMA\" → indicator \"ema\", period 20.\n"
    "- gap: a Drendel gap zone. \"support gap / drops into a gap / fills into support\" → target \"gap\", gap_kind \"support\". \"resistance gap / rejected at the gap\" → target \"gap\", gap_kind \"resistance\". A gap condition has NO operator/threshold/indicator.\n"
    "- price: use an explicit number from the note (current price is given as context).\n"
    "- Omit a ticker with no actionable level. Numbers must be positive.\n"
    "\n"
    "Examples (note → JSON):\n"
    "INTC | note: buy if it touches the 20 EMA →\n"
    '  {"symbol":"INTC","target":"indicator","indicator":"ema","period":20,"timeframe":"daily","operator":"touch","reason":"buy"}\n'
    "INTC | note: buy if it touches the 20 EMA then reclaims VWAP →\n"
    '  {"symbol":"INTC","type":"sequence","stages":['
    '{"target":"indicator","indicator":"ema","period":20,"timeframe":"daily","operator":"touch"},'
    '{"target":"indicator","indicator":"vwap","operator":"above"}],"reason":"buy: touch 20 EMA then reclaim VWAP"}\n'
    "AAPL | note: watching for a break above 320 →\n"
    '  {"symbol":"AAPL","target":"price","operator":"above","threshold":320,"reason":"breakout"}\n'
    "NVDA | note: support at 280, alert if it loses it →\n"
    '  {"symbol":"NVDA","target":"price","operator":"below","threshold":280,"reason":"support break"}\n'
    "TSLA | note: near the 50 day and back above vwap →\n"
    '  {"symbol":"TSLA","type":"and","stages":['
    '{"target":"indicator","indicator":"sma","period":50,"timeframe":"daily","operator":"touch"},'
    '{"target":"indicator","indicator":"vwap","operator":"above"}],"reason":"near 50 SMA and above VWAP"}\n'
    "AAPL | note: buy if it drops into a support gap, tests the 20 EMA then reclaims VWAP →\n"
    '  {"symbol":"AAPL","type":"sequence","stages":['
    '{"target":"gap","gap_kind":"support"},'
    '{"target":"indicator","indicator":"ema","period":20,"timeframe":"daily","operator":"touch"},'
    '{"target":"indicator","indicator":"vwap","operator":"above"}],"reason":"buy: into support gap, test 20 EMA, reclaim VWAP"}'
)


def _cond_label(c: dict) -> str:
    """Human label for one condition, including its operator (for stage chips)."""
    op = c.get("operator", "")
    if c.get("target_type") == "gap":
        return f"{c.get('gap_kind') or ''} gap".strip()   # no operator prefix ("enter" is implicit)
    if c.get("target_type") == "indicator":
        if c.get("indicator") == "vwap":
            base = "VWAP"
        else:
            base = f"{c.get('period') or ''} {(c.get('indicator') or '').upper()} ({c.get('timeframe') or 'daily'})".strip()
    else:
        thr = c.get("threshold")
        base = f"${thr:.2f}" if thr is not None else "—"
    return f"{op} {base}".strip()


def _label(a: PriceAlert) -> str:
    if a.combine:
        sep = " → " if a.combine == "sequence" else "  &  "
        return sep.join((s.get("label") or "") for s in (a.stages or []))
    # single condition — no operator prefix (operator is its own column in the UI)
    if a.target_type == "gap":
        return f"{a.gap_kind or ''} gap".strip()
    if a.target_type == "indicator":
        if a.indicator == "vwap":
            return "VWAP"
        tf = a.indicator_timeframe or "daily"
        return f"{a.indicator_period or ''} {(a.indicator or '').upper()} ({tf})".strip()
    return f"${a.threshold:.2f}" if a.threshold is not None else "—"


def _alert_out(a: PriceAlert) -> dict:
    return {
        "id": str(a.id),
        "symbol": a.symbol,
        "operator": a.operator,
        "threshold": a.threshold,
        "target_type": a.target_type,
        "indicator": a.indicator,
        "indicator_period": a.indicator_period,
        "indicator_timeframe": a.indicator_timeframe,
        "band_pct": a.band_pct,
        "last_level": a.last_level,
        "gap_kind": a.gap_kind,
        "gap_top": a.gap_top,
        "gap_bottom": a.gap_bottom,
        "label": _label(a),
        "combine": a.combine,
        "stages": a.stages,
        "current_stage": a.current_stage,
        "expires_at": a.expires_at.isoformat() if a.expires_at else None,
        "notify_steps": a.notify_steps,
        "reason": a.reason,
        "source": a.source,
        "watchlist_id": str(a.watchlist_id) if a.watchlist_id else None,
        "active": a.active,
        "triggered_at": a.triggered_at.isoformat() if a.triggered_at else None,
        "trigger_price": a.trigger_price,
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }


def _build_condition(r: dict) -> dict | None:
    """Validate a single condition spec → canonical condition dict, or None if invalid.

    Tolerant of the small model's common malformations: a nested `indicator` object,
    `type` used in place of `target`, and "touch" mis-tagged as a price target.
    """
    r = dict(r)
    # Flatten a nested indicator object, e.g. {"indicator": {"name":"ema","period":20}}.
    if isinstance(r.get("indicator"), dict):
        n = r["indicator"]
        r["period"] = r.get("period") if r.get("period") is not None else n.get("period")
        r["timeframe"] = r.get("timeframe") or n.get("timeframe")
        r["indicator"] = n.get("indicator") or n.get("type") or n.get("name")

    op = str(r.get("operator", "")).lower()
    ind = str(r.get("indicator") or "").lower()
    explicit = str(r.get("target") or r.get("target_type") or "").lower()
    type_hint = str(r.get("type") or "").lower()
    gap_kind = str(r.get("gap_kind") or r.get("kind") or "").lower()

    # ── Gap-zone condition ──
    if explicit == "gap" or type_hint == "gap" or gap_kind in ("support", "resistance"):
        if gap_kind not in ("support", "resistance"):
            return None   # a gap with no usable kind is not actionable
        cond = {"target_type": "gap", "operator": "enter", "threshold": None,
                "indicator": None, "period": None, "timeframe": None, "band_pct": None,
                "gap_kind": gap_kind, "last_level": None}
        cond["label"] = _cond_label(cond)
        return cond

    # "touch" only makes sense against a moving level → always an indicator.
    is_indicator = (ind in _INDICATORS or explicit == "indicator"
                    or type_hint == "indicator" or op == "touch")

    if is_indicator:
        if ind not in _INDICATORS and r.get("period"):
            ind = "ema"   # recover "touch the 20" with a period but no name → EMA
        if ind not in _INDICATORS:
            return None
        if ind == "vwap":
            period, tf = None, "intraday"
        else:
            try:
                period = int(r.get("period") if r.get("period") is not None else r.get("indicator_period"))
            except (TypeError, ValueError):
                return None
            if period <= 0:
                return None
            tf = str(r.get("timeframe") or r.get("indicator_timeframe") or "daily").lower()
            if tf not in _TIMEFRAMES:
                tf = "daily"
        if op not in _OPERATORS:
            op = "touch"
        try:
            band = float(r.get("band_pct") or 0.1)
        except (TypeError, ValueError):
            band = 0.1
        cond = {"target_type": "indicator", "operator": op, "threshold": None,
                "indicator": ind, "period": period, "timeframe": tf, "band_pct": band,
                "last_level": None}
    else:
        if op not in _PRICE_OPERATORS:
            return None
        try:
            threshold = float(r.get("threshold"))
        except (TypeError, ValueError):
            return None
        if threshold <= 0:
            return None
        cond = {"target_type": "price", "operator": op, "threshold": threshold,
                "indicator": None, "period": None, "timeframe": None, "band_pct": None,
                "last_level": None}
    cond["label"] = _cond_label(cond)
    return cond


def _build_alert(r: dict, *, source: str, watchlist_id=None) -> PriceAlert | None:
    """Validate an alert spec (LLM rule or manual body) → PriceAlert, or None if invalid."""
    sym = str(r.get("symbol", "")).upper().strip()
    if not sym:
        return None
    reason = (str(r.get("reason", "")) or None)
    typ = str(r.get("type") or "").lower()

    # ── Compound: sequence / and ──
    if typ in ("sequence", "and"):
        raw = r.get("stages")
        if not isinstance(raw, list):
            return None
        stages = [c for s in raw if isinstance(s, dict) for c in [_build_condition(s)] if c is not None]
        if not stages:
            return None
        if len(stages) >= 2:
            return PriceAlert(
                symbol=sym, operator="", threshold=None, target_type="compound",
                combine=typ, stages=stages, current_stage=0, awaiting_cross=False,
                notify_steps=bool(r.get("notify_steps", True)),
                reason=reason, source=source, watchlist_id=watchlist_id, active=True,
            )
        c = stages[0]   # only one valid stage → degrade to a single alert
        return _single_from_cond(sym, c, reason, source, watchlist_id)

    # ── Single condition ──
    c = _build_condition(r)
    if c is None:
        return None
    return _single_from_cond(sym, c, reason, source, watchlist_id)


def _single_from_cond(sym: str, c: dict, reason, source: str, watchlist_id) -> PriceAlert:
    return PriceAlert(
        symbol=sym, operator=c["operator"], threshold=c["threshold"], target_type=c["target_type"],
        indicator=c["indicator"], indicator_period=c["period"], indicator_timeframe=c["timeframe"],
        band_pct=c["band_pct"], gap_kind=c.get("gap_kind"),
        reason=reason, source=source, watchlist_id=watchlist_id, active=True,
    )


# ── Deterministic sequence backstop ───────────────────────────────────────────
# Small local models sometimes flatten a multi-step note into separate single alerts.
# When a note clearly signals a sequence and the model returned ≥2 single conditions for
# that symbol, merge them into one sequence (in returned order) so it behaves correctly
# regardless of the model.
_SEQ_KEYWORDS = ("then", " after ", "once ", "followed by", "and then")


def _has_seq_keyword(note: str) -> bool:
    n = f" {(note or '').lower()} "
    return any(k in n for k in _SEQ_KEYWORDS)


def _apply_sequence_backstop(rules: list, notes_by_symbol: dict[str, str]) -> list:
    groups: dict[str, list] = {}
    for r in rules:
        if isinstance(r, dict):
            groups.setdefault(str(r.get("symbol", "")).upper(), []).append(r)
    out: list = []
    for sym, grp in groups.items():
        has_compound = any(str(g.get("type", "")).lower() in ("sequence", "and") for g in grp)
        if (not has_compound) and _has_seq_keyword(notes_by_symbol.get(sym, "")):
            stages, reason = [], None
            for g in grp:
                if str(g.get("type", "")).lower() in ("sequence", "and"):
                    continue
                if _build_condition(g) is not None:            # only merge valid conditions
                    stages.append({k: v for k, v in g.items() if k not in ("symbol", "reason", "type")})
                    reason = reason or g.get("reason")
            if len(stages) >= 2:
                out.append({
                    "symbol": sym, "type": "sequence", "stages": stages,
                    "reason": reason or (notes_by_symbol.get(sym, "")[:80] or None),
                })
                continue
        out.extend(grp)
    return out


# ── Schemas ───────────────────────────────────────────────────────────────────
class GenerateRequest(BaseModel):
    watchlist_id: str | None = None
    date: str | None = None          # YYYY-MM-DD (for the daily list)


class AlertCreate(BaseModel):
    symbol: str
    target: str = "price"            # "price" | "indicator" | "gap"
    operator: str | None = None
    threshold: float | None = None
    indicator: str | None = None     # ema | sma | vwap
    period: int | None = None
    timeframe: str | None = None     # daily | intraday
    band_pct: float | None = None
    gap_kind: str | None = None      # support | resistance (when target="gap")
    reason: str | None = None


class AlertUpdate(BaseModel):
    operator: str | None = None
    threshold: float | None = None
    band_pct: float | None = None
    active: bool | None = None


async def _stamp_cond_level(symbol: str, c: dict, db: AsyncSession) -> None:
    if c.get("target_type") == "indicator":
        try:
            c["last_level"] = await indicators.current_level(
                symbol, c.get("indicator"), c.get("period"), c.get("timeframe"), db)
        except Exception:  # noqa: BLE001
            pass
    elif c.get("target_type") == "gap":
        try:
            price = await _quote_price(symbol, db)
            zone = await gaps.nearest_gap(symbol, c.get("gap_kind"), price, db)
            if zone:
                c["gap_top"], c["gap_bottom"] = zone["top"], zone["bottom"]
                c["last_level"] = zone["top"] if c.get("gap_kind") == "support" else zone["bottom"]
        except Exception:  # noqa: BLE001
            pass


async def _stamp_level(alert: PriceAlert | None, db: AsyncSession) -> None:
    """Compute the initial indicator level / gap band so the chart shows it immediately."""
    if alert is None:
        return
    if alert.combine:
        # sequence → only the first stage is watched initially; "and" → all stages
        targets = alert.stages if alert.combine == "and" else (alert.stages or [])[:1]
        for c in targets or []:
            await _stamp_cond_level(alert.symbol, c, db)
        alert.stages = list(alert.stages or [])  # reassign so the JSON update persists
        return
    if alert.target_type == "indicator":
        try:
            alert.last_level = await indicators.current_level(
                alert.symbol, alert.indicator, alert.indicator_period, alert.indicator_timeframe, db)
        except Exception:  # noqa: BLE001
            pass
    elif alert.target_type == "gap":
        try:
            price = await _quote_price(alert.symbol, db)
            zone = await gaps.nearest_gap(alert.symbol, alert.gap_kind, price, db)
            if zone:
                alert.gap_top, alert.gap_bottom = zone["top"], zone["bottom"]
                alert.last_level = zone["top"] if alert.gap_kind == "support" else zone["bottom"]
        except Exception:  # noqa: BLE001
            pass


# ── Generate from a watchlist ─────────────────────────────────────────────────
async def _quote_price(symbol: str, db: AsyncSession) -> float | None:
    try:
        res = await provider_router.get("quote", db=db, symbol=symbol)
        return (res.get("data") or {}).get("price")
    except HTTPException:
        return None
    except Exception:  # noqa: BLE001
        return None


@router.post("/generate")
async def generate_alerts(req: GenerateRequest, db: AsyncSession = Depends(get_db)):
    # 1. Resolve the source list's items (with notes)
    if req.date:
        try:
            d = date_cls.fromisoformat(req.date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid date, expected YYYY-MM-DD")
        q = select(WatchlistItem).where(WatchlistItem.target_date == d)
        source_wl = None
    elif req.watchlist_id:
        try:
            source_wl = UUID(req.watchlist_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid watchlist_id")
        q = select(WatchlistItem).where(
            WatchlistItem.watchlist_id == source_wl, WatchlistItem.target_date.is_(None)
        )
    else:
        raise HTTPException(status_code=400, detail="Provide watchlist_id or date")

    items = (await db.execute(q)).scalars().all()
    noted = [i for i in items if (i.notes or "").strip()]
    if not noted:
        return {"created": [], "count": 0, "message": "No watchlist notes to analyze."}

    # 2. Build context lines (symbol | current price | note)
    lines = []
    for it in noted:
        price = await _quote_price(it.symbol.upper(), db)
        price_str = f"{price}" if price is not None else "unknown"
        lines.append(f"{it.symbol.upper()} | current={price_str} | note: {it.notes.strip()}")
    user_payload = "\n".join(lines)

    # 3. LLM → structured rules
    raw = await ollama_chat(system=_SYSTEM_PROMPT, user=user_payload, json_mode=True)
    raw = raw.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=502, detail=f"LLM returned invalid JSON: {exc}. Raw: {raw[:200]}")

    rules = parsed.get("alerts") if isinstance(parsed, dict) else parsed
    if not isinstance(rules, list):
        raise HTTPException(status_code=502, detail="LLM did not return an alerts array")

    # 3b. Backstop: merge flattened multi-step notes into sequences.
    notes_by_symbol = {it.symbol.upper(): (it.notes or "") for it in noted}
    rules = _apply_sequence_backstop(rules, notes_by_symbol)

    valid_symbols = {i.symbol.upper() for i in noted}
    rules = [r for r in rules if isinstance(r, dict)
             and str(r.get("symbol", "")).upper() in valid_symbols]

    # 4a. Push to the self-hosted monitor (canonical) instead of persisting locally, when enabled.
    cfg = await monitor.get_config(db)
    if cfg["enabled"]:
        return await monitor.relay("POST", "/api/alerts/ingest", cfg, json={"rules": rules})

    # 4b. Otherwise validate + persist locally (auto-active).
    created = []
    for r in rules:
        alert = _build_alert(r, source="llm", watchlist_id=source_wl)
        if alert is None:
            continue
        await _stamp_level(alert, db)
        db.add(alert)
        await db.flush()
        await db.refresh(alert)
        created.append(_alert_out(alert))

    return {"created": created, "count": len(created)}


# ── Ingest (monitor server receives pushed alert rules from the computer) ───────
class IngestRequest(BaseModel):
    rules: list[dict] = []


@router.post("/ingest")
async def ingest_alerts(body: IngestRequest, db: AsyncSession = Depends(get_db)):
    """Build + stamp + persist a batch of LLM rule dicts. The push entry point used by a
    full app forwarding to its monitor. (Token-guarded via the router dependency.)"""
    created = []
    for r in body.rules:
        if not isinstance(r, dict):
            continue
        alert = _build_alert(r, source="llm")
        if alert is None:
            continue
        await _stamp_level(alert, db)
        db.add(alert)
        await db.flush()
        await db.refresh(alert)
        created.append(_alert_out(alert))
    return {"created": created, "count": len(created)}


# ── CRUD (proxied to the monitor server when push is enabled) ──────────────────
@router.get("")
async def list_alerts(db: AsyncSession = Depends(get_db)):
    relayed = await _relay_or_local("GET", "/api/alerts", db)
    if relayed is not _LOCAL:
        return relayed
    rows = (await db.execute(select(PriceAlert).order_by(PriceAlert.created_at.desc()))).scalars().all()
    return [_alert_out(a) for a in rows]


@router.post("")
async def create_alert(body: AlertCreate, db: AsyncSession = Depends(get_db)):
    relayed = await _relay_or_local("POST", "/api/alerts", db, json=body.model_dump())
    if relayed is not _LOCAL:
        return relayed
    alert = _build_alert(body.model_dump(), source="manual")
    if alert is None:
        raise HTTPException(status_code=400, detail="Invalid alert — check symbol, operator, threshold/indicator fields")
    await _stamp_level(alert, db)
    db.add(alert)
    await db.flush()
    await db.refresh(alert)
    return _alert_out(alert)


@router.patch("/{alert_id}")
async def update_alert(alert_id: UUID, body: AlertUpdate, db: AsyncSession = Depends(get_db)):
    relayed = await _relay_or_local("PATCH", f"/api/alerts/{alert_id}", db, json=body.model_dump(exclude_none=True))
    if relayed is not _LOCAL:
        return relayed
    alert = await db.get(PriceAlert, alert_id)
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found")
    if body.operator is not None:
        if body.operator.lower() not in _OPERATORS:
            raise HTTPException(status_code=400, detail="operator must be 'above', 'below' or 'touch'")
        alert.operator = body.operator.lower()
    if body.threshold is not None:
        if body.threshold <= 0:
            raise HTTPException(status_code=400, detail="threshold must be positive")
        alert.threshold = body.threshold
    if body.band_pct is not None and body.band_pct > 0:
        alert.band_pct = body.band_pct
    if body.active is not None:
        alert.active = body.active
        if body.active:  # re-arm clears the previous trigger
            alert.triggered_at = None
            alert.trigger_price = None
    await db.flush()
    await db.refresh(alert)
    return _alert_out(alert)


@router.delete("/{alert_id}")
async def delete_alert(alert_id: UUID, db: AsyncSession = Depends(get_db)):
    relayed = await _relay_or_local("DELETE", f"/api/alerts/{alert_id}", db)
    if relayed is not _LOCAL:
        return relayed
    alert = await db.get(PriceAlert, alert_id)
    if alert:
        await db.delete(alert)
    return {"status": "ok"}


# ── Test push ─────────────────────────────────────────────────────────────────
@router.post("/test-push")
async def test_push(db: AsyncSession = Depends(get_db)):
    # When push is enabled, test from the monitor (it holds the push creds + fires 24/7).
    relayed = await _relay_or_local("POST", "/api/alerts/test-push", db)
    if relayed is not _LOCAL:
        return relayed
    delivered = await notifier.send_push(
        "EdgeLog test", "✅ Push notifications are working.", db,
    )
    if not delivered:
        raise HTTPException(status_code=503, detail="No notification channel configured")
    return {"delivered": delivered}
