"""Background price-alert evaluator.

Polls live quotes for active alerts during regular trading hours and fires a phone push
when a threshold is crossed. Runs server-side (independent of any browser) so alerts work
when the app isn't open. Same start()/stop() lifecycle as the live feed.

Note: gates on RTH weekday hours only — market holidays are not handled (a holiday would
poll but quotes return the prior close). Good enough for v1.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, time, timezone

from dateutil import tz
from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.models.price_alert import PriceAlert
from app.services import gaps, indicators, monitor, notifier, provider_router


def _label(a: PriceAlert) -> str:
    if a.combine:
        sep = " → " if a.combine == "sequence" else "  &  "
        return sep.join((s.get("label") or "") for s in (a.stages or []))
    if a.target_type == "gap":
        return f"{a.gap_kind or ''} gap".strip()
    if a.target_type == "indicator":
        if a.indicator == "vwap":
            return "VWAP"
        tf = a.indicator_timeframe or "daily"
        return f"{a.indicator_period or ''} {(a.indicator or '').upper()} ({tf})".strip()
    return f"${a.threshold}"


def _single_cond(a: PriceAlert) -> dict:
    return {
        "target_type": a.target_type, "operator": a.operator, "threshold": a.threshold,
        "indicator": a.indicator, "period": a.indicator_period,
        "timeframe": a.indicator_timeframe, "band_pct": a.band_pct,
        "gap_kind": a.gap_kind,
    }


async def _eval_condition(symbol: str, price: float, cond: dict, db) -> tuple[bool, float | None]:
    """Evaluate one condition against the live price. Stamps cond level(s) for the UI."""
    if cond.get("target_type") == "gap":
        # "Enters the zone": fire when price is inside the nearest open matching gap band.
        zone = await gaps.nearest_gap(symbol, cond.get("gap_kind"), price, db)
        if zone is None:
            return False, None
        cond["gap_top"], cond["gap_bottom"] = zone["top"], zone["bottom"]
        near = zone["top"] if cond.get("gap_kind") == "support" else zone["bottom"]
        cond["last_level"] = near
        return (zone["bottom"] <= price <= zone["top"]), near
    if cond.get("target_type") == "indicator":
        level = await indicators.current_level(
            symbol, cond.get("indicator"), cond.get("period"), cond.get("timeframe"), db)
        if level is None:
            return False, None
        cond["last_level"] = level
    else:
        level = cond.get("threshold")
        if level is None:
            return False, None
    op = cond.get("operator")
    band = (cond.get("band_pct") or 0.1) / 100
    if op == "above":
        hit = price >= level
    elif op == "below":
        hit = price <= level
    elif op == "touch":
        hit = level > 0 and abs(price - level) / level <= band
    else:
        hit = False
    return hit, level

logger = logging.getLogger(__name__)

_ET = tz.gettz("America/New_York")
_POLL_SECONDS = 60
_CLOSED_SLEEP = 300


def _market_open(now: datetime | None = None) -> bool:
    now = now or datetime.now(_ET)
    if now.weekday() >= 5:                      # Sat/Sun
        return False
    return time(9, 30) <= now.time() <= time(16, 0)


class AlertEvaluator:
    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._stopping = False

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stopping = False
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        self._stopping = True
        if self._task is not None:
            self._task.cancel()
        self._task = None

    async def _delegated(self) -> bool:
        """On the computer, idle while alerts are pushed to the monitor (it fires them).
        The monitor itself always evaluates."""
        if settings.EDGELOG_ROLE == "monitor":
            return False
        try:
            async with AsyncSessionLocal() as db:
                return (await monitor.get_config(db))["enabled"]
        except Exception:  # noqa: BLE001
            return False

    async def _run(self) -> None:
        while not self._stopping:
            try:
                if await self._delegated():
                    await asyncio.sleep(_CLOSED_SLEEP)
                    continue
                if not _market_open():
                    await asyncio.sleep(_CLOSED_SLEEP)
                    continue
                await self._tick()
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001
                logger.warning("alert_evaluator: tick failed: %s", exc)
            await asyncio.sleep(_POLL_SECONDS)

    async def _tick(self) -> None:
        async with AsyncSessionLocal() as db:
            alerts = (await db.execute(
                select(PriceAlert).where(PriceAlert.active.is_(True))
            )).scalars().all()
            if not alerts:
                return

            # one quote per distinct symbol
            prices: dict[str, float | None] = {}
            for sym in {a.symbol.upper() for a in alerts}:
                try:
                    res = await provider_router.get("quote", db=db, symbol=sym)
                    prices[sym] = (res.get("data") or {}).get("price")
                except Exception:  # noqa: BLE001
                    prices[sym] = None

            now = datetime.now(timezone.utc)
            dirty = False  # any DB change to persist (a trigger, advance, or updated level)
            for a in alerts:
                # Expiry → deactivate without firing.
                if a.expires_at and now > a.expires_at:
                    a.active = False
                    dirty = True
                    continue
                price = prices.get(a.symbol.upper())
                if price is None:
                    continue

                if not a.combine:
                    if await self._eval_single(a, price, db, now):
                        dirty = True
                    elif a.target_type in ("indicator", "gap"):
                        dirty = True   # last_level / gap band may have updated
                elif a.combine == "and":
                    if await self._eval_and(a, price, db, now):
                        dirty = True
                else:  # sequence
                    if await self._eval_sequence(a, price, db, now):
                        dirty = True

            if dirty:
                await db.commit()

    # ── per-alert handlers (return True if the row changed) ───────────────────
    async def _eval_single(self, a: PriceAlert, price: float, db, now: datetime) -> bool:
        cond = _single_cond(a)
        hit, level = await _eval_condition(a.symbol, price, cond, db)
        if a.target_type == "indicator" and level is not None and a.last_level != level:
            a.last_level = level
        if a.target_type == "gap":
            a.gap_top, a.gap_bottom = cond.get("gap_top"), cond.get("gap_bottom")
            if level is not None:
                a.last_level = level
        if not hit:
            return False
        a.active = False
        a.triggered_at = now
        a.trigger_price = price
        lbl = _label(a)
        if a.target_type == "gap":
            zone = (f" {round(a.gap_bottom, 2)}–{round(a.gap_top, 2)}"
                    if a.gap_top is not None and a.gap_bottom is not None else "")
            title = f"🔔 {a.symbol} entered {lbl}"
            msg = f"{a.symbol} is {price} (entered {lbl}{zone})"
        else:
            verb = {"above": "≥", "below": "≤", "touch": "touched"}.get(a.operator, a.operator)
            extra = f" = {round(level, 4)}" if a.target_type == "indicator" and level is not None else ""
            title = f"🔔 {a.symbol} {a.operator} {lbl}"
            msg = f"{a.symbol} is {price} ({verb} {lbl}{extra})"
        if a.reason:
            msg += f" — {a.reason}"
        await notifier.send_push(title, msg, db)
        return True

    async def _eval_and(self, a: PriceAlert, price: float, db, now: datetime) -> bool:
        stages = a.stages or []
        if not stages:
            return False
        results = [await _eval_condition(a.symbol, price, c, db) for c in stages]
        flag_modified(a, "stages")  # last_level may have changed
        if not all(hit for hit, _ in results):
            return True
        a.active = False
        a.triggered_at = now
        a.trigger_price = price
        msg = f"{a.symbol} at {price} — {_label(a)}"
        if a.reason:
            msg += f" — {a.reason}"
        await notifier.send_push(f"🔔 {a.symbol} setup hit", msg, db)
        return True

    async def _eval_sequence(self, a: PriceAlert, price: float, db, now: datetime) -> bool:
        stages = a.stages or []
        idx = a.current_stage
        if idx >= len(stages):
            a.active = False
            return True
        cond = stages[idx]
        hit, _ = await _eval_condition(a.symbol, price, cond, db)
        flag_modified(a, "stages")

        # Cross-reset: a just-armed stage that's already true must go false then true again.
        if a.awaiting_cross:
            if not hit:
                a.awaiting_cross = False
            return True
        if not hit:
            return True

        if idx == len(stages) - 1:
            a.active = False
            a.triggered_at = now
            a.trigger_price = price
            msg = f"{a.symbol} at {price} — setup complete: {_label(a)}"
            if a.reason:
                msg += f" — {a.reason}"
            await notifier.send_push(f"🔔 {a.symbol} setup complete", msg, db)
            return True

        # advance to the next stage
        a.current_stage = idx + 1
        nxt = stages[idx + 1]
        nhit, _ = await _eval_condition(a.symbol, price, nxt, db)
        a.awaiting_cross = bool(nhit)
        flag_modified(a, "stages")
        if a.notify_steps:
            await notifier.send_push(
                f"🔔 {a.symbol} step {idx + 1}/{len(stages)}",
                f"{a.symbol} hit {cond.get('label', '')} — now watching {nxt.get('label', '')}"
                + (f" — {a.reason}" if a.reason else ""),
                db,
            )
        return True


# module-level singleton
evaluator = AlertEvaluator()
