"""Price alerts — LLM generation from watchlist notes, CRUD, and a test push.

Generated alerts auto-activate; they're editable/disable-able afterward. A background
evaluator (services/alert_evaluator.py) checks them against live quotes and pushes.
"""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import date as date_cls
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_token
from app.core.database import AsyncSessionLocal, get_db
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

# Rule validation/labeling lives in services/alert_rules.py (shared with the
# alert_gen pipeline); aliased here to keep this module's call sites unchanged.
from app.services.alert_rules import (                      # noqa: E402
    OPERATORS as _OPERATORS,
    alert_label as _label,
    apply_sequence_backstop as _apply_sequence_backstop,
    build_alert as _build_alert,
)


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


# ── Schemas ───────────────────────────────────────────────────────────────────
class GenerateRequest(BaseModel):
    watchlist_id: str | None = None
    date: str | None = None          # YYYY-MM-DD (for the daily list)


class AlertCreate(BaseModel):
    symbol: str
    target: str = "price"            # "price" | "indicator" | "gap" | "gapmove"
    operator: str | None = None
    threshold: float | None = None
    indicator: str | None = None     # ema | sma | vwap
    period: int | None = None
    timeframe: str | None = None     # daily | intraday
    band_pct: float | None = None
    gap_kind: str | None = None      # support | resistance (when target="gap")
    direction: str | None = None     # up | down (when target="gapmove")
    gap_pct: float | None = None     # min open-gap % (when target="gapmove"; 0/None = any)
    reason: str | None = None
    # Compound (manual multi-step) — when set, `target`/single fields are ignored and
    # `stages` (each a condition dict with a `target`) is used. `_build_alert` handles it.
    type: str | None = None          # "sequence" | "and" | "or"
    stages: list[dict] | None = None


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


async def _resolve_noted_items(req: GenerateRequest, db: AsyncSession):
    """Resolve the source list → (items-with-notes, watchlist UUID or None)."""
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
    return [i for i in items if (i.notes or "").strip()], source_wl


async def _create_or_relay(rules: list[dict], source_wl, db: AsyncSession):
    """Existing create-or-relay path, unchanged wire contract (monitor /ingest)."""
    cfg = await monitor.get_config(db)
    if cfg["enabled"]:
        return await monitor.relay("POST", "/api/alerts/ingest", cfg, json={"rules": rules})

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


@router.post("/generate")
async def generate_alerts(req: GenerateRequest, db: AsyncSession = Depends(get_db)):
    """No-preview compatibility path: per-symbol grounded pipeline (one LLM call
    per noted item — slower than the old batch call, far more accurate),
    auto-accepting every valid proposal including ones with warnings."""
    from app.services.alert_gen import load_injection_context, propose_for_item

    noted, source_wl = await _resolve_noted_items(req, db)
    if not noted:
        return {"created": [], "count": 0, "message": "No watchlist notes to analyze."}

    inject = await load_injection_context(db)
    rules: list[dict] = []
    for item in noted:
        result = await propose_for_item(item, db, inject=inject)
        if result.error:
            logger.warning("alert generate: %s failed: %s", result.symbol, result.error)
            continue
        rules.extend(p.rule for p in result.proposals if not p.skipped)

    return await _create_or_relay(rules, source_wl, db)


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data)}\n\n"


@router.post("/generate/preview")
async def generate_alerts_preview(req: GenerateRequest, request: Request,
                                  db: AsyncSession = Depends(get_db)):
    """SSE: stream per-symbol alert proposals (with labels, warnings and skips)
    WITHOUT creating anything. The UI reviews/edits and then POSTs the kept
    rules to /generate/confirm."""
    from fastapi.responses import StreamingResponse
    from app.services.alert_gen import load_injection_context, propose_for_item

    noted, source_wl = await _resolve_noted_items(req, db)
    queue: asyncio.Queue = asyncio.Queue()

    async def _worker() -> None:
        try:
            total = len(noted)
            await queue.put({"stage": "start", "total": total,
                             "watchlist_id": str(source_wl) if source_wl else None,
                             **({"message": "No watchlist notes to analyze."} if not total else {})})
            # Own session — the streaming response outlives this request's dependency scope.
            async with AsyncSessionLocal() as wdb:
                inject = await load_injection_context(wdb)
                for i, item in enumerate(noted):
                    result = await propose_for_item(item, wdb, inject=inject)
                    await queue.put({"stage": "symbol", "index": i, "total": total,
                                     "progress": int(100 * (i + 1) / max(total, 1)),
                                     **result.out()})
            await queue.put({"stage": "done", "progress": 100})
        except asyncio.CancelledError:
            pass   # client disconnected — exit cleanly
        except Exception as exc:  # noqa: BLE001
            await queue.put({"stage": "error", "message": str(exc)})
        finally:
            await queue.put(None)   # sentinel

    task = asyncio.create_task(_worker())

    async def generate():
        # One persistent get-task so no orphaned waiters steal queue items
        # (same pattern as research.ai_scan).
        get_task: asyncio.Task = asyncio.ensure_future(queue.get())
        try:
            while True:
                if await request.is_disconnected():
                    get_task.cancel()
                    task.cancel()
                    return
                done, _ = await asyncio.wait({get_task}, timeout=1.0)
                if not done:
                    continue
                item = get_task.result()
                if item is None:
                    return
                yield _sse(item)
                get_task = asyncio.ensure_future(queue.get())
        finally:
            get_task.cancel()
            if not task.done():
                task.cancel()

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class ConfirmRequest(BaseModel):
    rules: list[dict] = []
    watchlist_id: str | None = None
    # Few-shot memory: per-symbol {note, rules} pairs the user approved (possibly edited)
    examples: list[dict] | None = None


@router.post("/generate/confirm")
async def confirm_generated_alerts(body: ConfirmRequest, db: AsyncSession = Depends(get_db)):
    """Create (or relay to the monitor) the rules kept in the preview UI.
    Same wire contract as /ingest — the monitor repo needs no changes."""
    source_wl = None
    if body.watchlist_id:
        try:
            source_wl = UUID(body.watchlist_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid watchlist_id")

    bad = [i for i, r in enumerate(body.rules)
           if not isinstance(r, dict) or _build_alert(r, source="llm") is None]
    if bad:
        raise HTTPException(status_code=400, detail=f"Invalid rules at indexes {bad}")

    await _store_examples(body.examples, db)
    return await _create_or_relay(body.rules, source_wl, db)


async def _store_examples(examples: list[dict] | None, db: AsyncSession) -> None:
    """Few-shot memory write path (Phase 4) — populated on confirm."""
    if not examples:
        return
    try:
        from app.services.alert_gen import store_examples
        await store_examples(examples, db)
    except Exception as exc:  # noqa: BLE001 — memory is best-effort, never blocks creation
        logger.warning("alert examples store failed: %s", exc)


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
