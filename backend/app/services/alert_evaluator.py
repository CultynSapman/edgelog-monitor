"""Background price-alert evaluator.

Two cooperating paths, both server-side (work with no browser open):

* **Tick path** — subscribes every active alert's symbol to the live trade stream
  (services/live_feed) and fires the wick-prone *single* price/indicator/gap
  alerts on the exact trade that breaches, comparing against the level the poll
  path stamped. This is what stops a momentary spike to a level from slipping
  between polls.
* **Poll path** — the original 60s loop. Now also the level-refresher (keeps
  ``last_level`` / gap bands fresh for the tick path) and the BACKSTOP: it still
  fires everything, so alerts work even when the stream is down, and it owns the
  tick-independent kinds (gapmove = a day fact; compound and/or/sequence).

A short TTL ``_recently_fired`` guard dedupes the two paths so an alert fires once.

Note: gates on RTH weekday hours only — market holidays are not handled (a holiday
would poll but quotes return the prior close). Good enough for v1.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, time, timezone
from time import monotonic as _monotonic

from dateutil import tz
from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.models.price_alert import PriceAlert
from app.services import gaps, indicators, monitor, notifier, provider_router
from app.services.live_feed import feed


def _or_branches(stages: list) -> list[list[int]]:
    """OR alert branches as stage-index lists: stages sharing a 'group' value are
    ANDed within one branch; ungrouped stages are solo branches."""
    branches: dict = {}
    for i, s in enumerate(stages or []):
        key = s.get("group") if isinstance(s, dict) and s.get("group") is not None else f"_solo{i}"
        branches.setdefault(key, []).append(i)
    return list(branches.values())


def _label(a: PriceAlert) -> str:
    if a.combine == "or":
        stages = a.stages or []
        return " | ".join(
            " & ".join((stages[i].get("label") or "") for i in branch)
            for branch in _or_branches(stages)
        )
    if a.combine:
        sep = " → " if a.combine == "sequence" else "  &  "
        return sep.join((s.get("label") or "") for s in (a.stages or []))
    if a.target_type == "gapmove":
        pct = a.band_pct or 0   # band_pct stores min gap % for gapmove singles
        return f"gap {a.gap_kind or ''}".strip() + (f" ≥{pct:g}%" if pct else "")
    if a.target_type == "gap":
        return f"{a.gap_kind or ''} gap".strip()
    if a.target_type == "indicator":
        if a.indicator == "vwap":
            return "VWAP"
        tf = a.indicator_timeframe or "daily"
        return f"{a.indicator_period or ''} {(a.indicator or '').upper()} ({tf})".strip()
    return f"${a.threshold}"


def _single_cond(a: PriceAlert) -> dict:
    if a.target_type == "gapmove":
        # Column overload for gapmove singles: gap_kind=direction, band_pct=min gap %.
        return {"target_type": "gapmove", "direction": a.gap_kind,
                "gap_pct": a.band_pct, "operator": "", "threshold": None}
    return {
        "target_type": a.target_type, "operator": a.operator, "threshold": a.threshold,
        "indicator": a.indicator, "period": a.indicator_period,
        "timeframe": a.indicator_timeframe, "band_pct": a.band_pct,
        "gap_kind": a.gap_kind,
    }


async def _eval_condition(symbol: str, price: float, cond: dict, db,
                          quote: dict | None = None) -> tuple[bool, float | None]:
    """Evaluate one condition against the live price. Stamps cond level(s) for the UI."""
    if cond.get("target_type") == "gapmove":
        # Today's OPEN gapped vs the prior close — a fact about the day once set.
        o = (quote or {}).get("open")
        pc = (quote or {}).get("prev_close")
        if not o or not pc or pc <= 0:
            return False, None
        gap = (o - pc) / pc * 100
        cond["last_level"] = pc
        need = float(cond.get("gap_pct") or 0)
        if cond.get("direction") == "down":
            hit = gap <= -need if need else gap < 0
        else:
            hit = gap >= need if need else gap > 0
        return hit, pc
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
        self._fast_task: asyncio.Task | None = None
        self._stopping = False
        # Tick-path state
        self._held: set[str] = set()              # symbols subscribed on the feed
        self._last_px: dict[str, float] = {}      # latest streamed price per symbol
        self._dirty: set[str] = set()             # symbols with a fresh tick to evaluate
        self._wake = asyncio.Event()
        self._fire_lock = asyncio.Lock()
        self._recently_fired: dict[str, float] = {}   # alert id → monotonic ts (dedup TTL)

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stopping = False
            feed.add_listener(self._on_trade)
            self._task = asyncio.create_task(self._run())
            self._fast_task = asyncio.create_task(self._fast_loop())

    async def stop(self) -> None:
        self._stopping = True
        self._wake.set()                 # unblock the fast loop so it can exit
        feed.remove_listener(self._on_trade)
        for t in (self._task, self._fast_task):
            if t is not None:
                t.cancel()
        self._task = self._fast_task = None

    # ── feed subscription bookkeeping ─────────────────────────────────────────
    async def _sync_holds(self, want: set[str]) -> None:
        """Subscribe/unsubscribe the feed so it streams exactly the active-alert
        symbols (lazily boots the feed on first hold)."""
        for s in want - self._held:
            try:
                await feed.hold(s)
            except Exception:  # noqa: BLE001
                pass
        for s in self._held - want:
            try:
                await feed.release(s)
            except Exception:  # noqa: BLE001
                pass
        self._held = want

    def _on_trade(self, symbol: str, price, volume, ts) -> None:
        """Feed listener (sync, hot path) — stash the price and flag the symbol."""
        if symbol not in self._held:
            return
        try:
            self._last_px[symbol] = float(price)
        except (TypeError, ValueError):
            return
        self._dirty.add(symbol)
        self._wake.set()

    def _prune_fired(self) -> None:
        if len(self._recently_fired) > 64:
            cutoff = _monotonic() - 300
            self._recently_fired = {k: v for k, v in self._recently_fired.items() if v > cutoff}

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
                    if self._held:        # push enabled mid-session → stop streaming here
                        await self._sync_holds(set())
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
            # Keep the live stream subscribed to exactly the active-alert symbols.
            await self._sync_holds({a.symbol.upper() for a in alerts})
            self._prune_fired()
            if not alerts:
                return

            # one quote per distinct symbol — keep the full dict (gapmove
            # conditions read today's open + prev_close, not just the price)
            quotes: dict[str, dict] = {}
            for sym in {a.symbol.upper() for a in alerts}:
                try:
                    res = await provider_router.get("quote", db=db, symbol=sym)
                    quotes[sym] = res.get("data") or {}
                except Exception:  # noqa: BLE001
                    quotes[sym] = {}

            now = datetime.now(timezone.utc)
            dirty = False  # any DB change to persist (a trigger, advance, or updated level)
            for a in alerts:
                # Expiry → deactivate without firing.
                if a.expires_at and now > a.expires_at:
                    a.active = False
                    dirty = True
                    continue
                quote = quotes.get(a.symbol.upper()) or {}
                price = quote.get("price")
                if price is None:
                    continue

                if not a.combine:
                    if await self._eval_single(a, price, db, now, quote):
                        dirty = True
                    elif a.target_type in ("indicator", "gap"):
                        dirty = True   # last_level / gap band may have updated
                elif a.combine == "and":
                    if await self._eval_and(a, price, db, now, quote):
                        dirty = True
                elif a.combine == "or":
                    if await self._eval_or(a, price, db, now, quote):
                        dirty = True
                else:  # sequence
                    if await self._eval_sequence(a, price, db, now, quote):
                        dirty = True

            if dirty:
                await db.commit()

    # ── per-alert handlers (return True if the row changed) ───────────────────
    async def _eval_single(self, a: PriceAlert, price: float, db, now: datetime,
                           quote: dict | None = None) -> bool:
        if str(a.id) in self._recently_fired:
            return False   # the tick path already fired this — don't double-fire
        cond = _single_cond(a)
        hit, level = await _eval_condition(a.symbol, price, cond, db, quote)
        if a.target_type == "indicator" and level is not None and a.last_level != level:
            a.last_level = level
        if a.target_type == "gap":
            a.gap_top, a.gap_bottom = cond.get("gap_top"), cond.get("gap_bottom")
            if level is not None:
                a.last_level = level
        if not hit:
            return False
        await self._fire_single(a, price, level, db, now, quote)
        return True

    async def _fire_single(self, a: PriceAlert, price: float, level, db,
                           now: datetime, quote: dict | None = None) -> None:
        """Mark a single alert triggered + push. Shared by the poll and tick paths;
        registers the dedup mark so the other path skips it."""
        a.active = False
        a.triggered_at = now
        a.trigger_price = price
        self._recently_fired[str(a.id)] = _monotonic()
        lbl = _label(a)
        if a.target_type == "gap":
            zone = (f" {round(a.gap_bottom, 2)}–{round(a.gap_top, 2)}"
                    if a.gap_top is not None and a.gap_bottom is not None else "")
            title = f"🔔 {a.symbol} entered {lbl}"
            msg = f"{a.symbol} is {price} (entered {lbl}{zone})"
        elif a.target_type == "gapmove":
            title = f"🔔 {a.symbol} {lbl}"
            msg = f"{a.symbol} opened {(quote or {}).get('open')} vs prior close {(quote or {}).get('prev_close')} ({lbl})"
        else:
            verb = {"above": "≥", "below": "≤", "touch": "touched"}.get(a.operator, a.operator)
            extra = f" = {round(level, 4)}" if a.target_type == "indicator" and level is not None else ""
            title = f"🔔 {a.symbol} {a.operator} {lbl}"
            msg = f"{a.symbol} is {price} ({verb} {lbl}{extra})"
        if a.reason:
            msg += f" — {a.reason}"
        await notifier.send_push(title, msg, db)

    # ── tick path: fire single price/indicator/gap alerts on the breaching trade ──
    @staticmethod
    def _fast_hit(a: PriceAlert, price: float) -> tuple[bool, float | None]:
        """Breach check against the level the poll path stamped — pure, no I/O.
        Mirrors _eval_condition's comparison exactly. Gapmove is excluded (it needs
        the day's open/prev_close, not a tick — the poll path owns it)."""
        op = a.operator
        if a.target_type == "gap":
            if a.gap_top is None or a.gap_bottom is None:
                return False, None
            near = a.gap_top if a.gap_kind == "support" else a.gap_bottom
            return (a.gap_bottom <= price <= a.gap_top), near
        if a.target_type == "indicator":
            level = a.last_level
        elif a.target_type == "price":
            level = a.threshold
        else:
            return False, None
        if level is None:
            return False, None
        band = (a.band_pct or 0.1) / 100
        if op == "above":
            hit = price >= level
        elif op == "below":
            hit = price <= level
        elif op == "touch":
            hit = level > 0 and abs(price - level) / level <= band
        else:
            hit = False
        return hit, level

    async def _fast_eval_symbol(self, sym: str, price: float, db) -> None:
        now = datetime.now(timezone.utc)
        alerts = (await db.execute(
            select(PriceAlert).where(
                PriceAlert.active.is_(True),
                PriceAlert.symbol == sym,
                PriceAlert.combine.is_(None),
                PriceAlert.target_type.in_(("price", "indicator", "gap")),
            )
        )).scalars().all()
        for a in alerts:
            if a.expires_at and now > a.expires_at:
                continue
            hit, level = self._fast_hit(a, price)
            if not hit:
                continue
            async with self._fire_lock:
                if str(a.id) in self._recently_fired:
                    continue
                await self._fire_single(a, price, level, db, now, None)
                await db.commit()

    async def _fast_loop(self) -> None:
        """Drain freshly-ticked symbols and fire any breaching single alerts."""
        while not self._stopping:
            try:
                await self._wake.wait()
                self._wake.clear()
                if self._stopping:
                    break
                syms = list(self._dirty)
                self._dirty.clear()
                if not syms or not _market_open() or await self._delegated():
                    continue
                async with AsyncSessionLocal() as db:
                    for sym in syms:
                        price = self._last_px.get(sym)
                        if price is not None:
                            await self._fast_eval_symbol(sym, price, db)
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001
                logger.warning("alert_evaluator: fast tick failed: %s", exc)
                await asyncio.sleep(1)

    async def _eval_and(self, a: PriceAlert, price: float, db, now: datetime,
                        quote: dict | None = None) -> bool:
        stages = a.stages or []
        if not stages:
            return False
        results = [await _eval_condition(a.symbol, price, c, db, quote) for c in stages]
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

    async def _eval_or(self, a: PriceAlert, price: float, db, now: datetime,
                       quote: dict | None = None) -> bool:
        """Fire when ANY branch is satisfied. Branches = stages grouped by their
        'group' tag (same group = simultaneous AND); ungrouped stages stand alone."""
        stages = a.stages or []
        if not stages:
            return False
        results = [await _eval_condition(a.symbol, price, c, db, quote) for c in stages]
        flag_modified(a, "stages")  # last_level may have changed
        winner: list[int] | None = None
        for branch in _or_branches(stages):
            if all(results[i][0] for i in branch):
                winner = branch
                break
        if winner is None:
            return True
        a.active = False
        a.triggered_at = now
        a.trigger_price = price
        won = " & ".join((stages[i].get("label") or "") for i in winner)
        msg = f"{a.symbol} at {price} — {won} (of: {_label(a)})"
        if a.reason:
            msg += f" — {a.reason}"
        await notifier.send_push(f"🔔 {a.symbol} setup hit", msg, db)
        return True

    async def _eval_sequence(self, a: PriceAlert, price: float, db, now: datetime,
                             quote: dict | None = None) -> bool:
        stages = a.stages or []
        idx = a.current_stage
        if idx >= len(stages):
            a.active = False
            return True
        cond = stages[idx]
        hit, _ = await _eval_condition(a.symbol, price, cond, db, quote)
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
        nhit, _ = await _eval_condition(a.symbol, price, nxt, db, quote)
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
