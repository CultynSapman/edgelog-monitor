"""Alert rule validation + labeling — the wire-contract layer.

Moved verbatim from api/alerts.py so services (alert_gen) can dry-run-validate
LLM rules without importing the API module (circular import). The rule-dict
shapes accepted by ``build_alert`` are ALSO the contract of the monitor's
``/api/alerts/ingest`` endpoint (separate mirrored repo) — do not change them.
"""
from __future__ import annotations

from app.models.price_alert import PriceAlert

OPERATORS = {"above", "below", "touch"}
PRICE_OPERATORS = {"above", "below"}
INDICATORS = {"ema", "sma", "vwap"}
TIMEFRAMES = {"daily", "intraday"}


def cond_label(c: dict) -> str:
    """Human label for one condition, including its operator (for stage chips)."""
    op = c.get("operator", "")
    if c.get("target_type") == "gapmove":
        pct = c.get("gap_pct") or 0
        return f"gap {c.get('direction') or ''}".strip() + (f" ≥{pct:g}%" if pct else "")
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


def or_branches(stages: list) -> list[list]:
    """Group an OR alert's flat stages into branches: stages sharing a 'group'
    value are ANDed within one branch; ungrouped stages are solo branches."""
    branches: dict = {}
    for i, s in enumerate(stages or []):
        key = s.get("group") if isinstance(s, dict) and s.get("group") is not None else f"_solo{i}"
        branches.setdefault(key, []).append(s)
    return list(branches.values())


def alert_label(a: PriceAlert) -> str:
    if a.combine == "or":
        return " | ".join(
            " & ".join((s.get("label") or "") for s in branch)
            for branch in or_branches(a.stages or [])
        )
    if a.combine:
        sep = " → " if a.combine == "sequence" else "  &  "
        return sep.join((s.get("label") or "") for s in (a.stages or []))
    # single condition — no operator prefix (operator is its own column in the UI)
    if a.target_type == "gapmove":
        pct = a.band_pct or 0   # band_pct stores the min gap % for gapmove singles
        return f"gap {a.gap_kind or ''}".strip() + (f" ≥{pct:g}%" if pct else "")
    if a.target_type == "gap":
        return f"{a.gap_kind or ''} gap".strip()
    if a.target_type == "indicator":
        if a.indicator == "vwap":
            return "VWAP"
        tf = a.indicator_timeframe or "daily"
        return f"{a.indicator_period or ''} {(a.indicator or '').upper()} ({tf})".strip()
    return f"${a.threshold:.2f}" if a.threshold is not None else "—"


def build_condition(r: dict) -> dict | None:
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
    direction = str(r.get("direction") or "").lower()

    def _with_group(cond: dict) -> dict:
        # 'group' tags OR branches: same group = ANDed within one branch.
        try:
            if r.get("group") is not None:
                cond["group"] = int(r["group"])
        except (TypeError, ValueError):
            pass
        cond["label"] = cond_label(cond)
        return cond

    # ── Gap-move condition (today's open vs prior close: "gaps up/down [X%]") ──
    if explicit in ("gapmove", "gap_move") or type_hint in ("gapmove", "gap_move") \
            or direction in ("up", "down"):
        if direction not in ("up", "down"):
            return None
        try:
            gap_pct = float(r.get("gap_pct") or 0)
        except (TypeError, ValueError):
            gap_pct = 0.0
        return _with_group({
            "target_type": "gapmove", "operator": "", "threshold": None,
            "indicator": None, "period": None, "timeframe": None, "band_pct": None,
            "gap_kind": None, "direction": direction, "gap_pct": max(0.0, gap_pct),
            "last_level": None,
        })

    # ── Gap-zone condition ──
    if explicit == "gap" or type_hint == "gap" or gap_kind in ("support", "resistance"):
        if gap_kind not in ("support", "resistance"):
            return None   # a gap with no usable kind is not actionable
        return _with_group({
            "target_type": "gap", "operator": "enter", "threshold": None,
            "indicator": None, "period": None, "timeframe": None, "band_pct": None,
            "gap_kind": gap_kind, "last_level": None,
        })

    # "touch" only makes sense against a moving level → always an indicator.
    is_indicator = (ind in INDICATORS or explicit == "indicator"
                    or type_hint == "indicator" or op == "touch")

    if is_indicator:
        if ind not in INDICATORS and r.get("period"):
            ind = "ema"   # recover "touch the 20" with a period but no name → EMA
        if ind not in INDICATORS:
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
            if tf not in TIMEFRAMES:
                tf = "daily"
        if op not in OPERATORS:
            op = "touch"
        try:
            band = float(r.get("band_pct") or 0.1)
        except (TypeError, ValueError):
            band = 0.1
        cond = {"target_type": "indicator", "operator": op, "threshold": None,
                "indicator": ind, "period": period, "timeframe": tf, "band_pct": band,
                "last_level": None}
    else:
        if op not in PRICE_OPERATORS:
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
    return _with_group(cond)


def build_alert(r: dict, *, source: str, watchlist_id=None) -> PriceAlert | None:
    """Validate an alert spec (LLM rule or manual body) → PriceAlert, or None if invalid."""
    sym = str(r.get("symbol", "")).upper().strip()
    if not sym:
        return None
    reason = (str(r.get("reason", "")) or None)
    typ = str(r.get("type") or "").lower()

    # ── Compound: sequence / and / or ──
    if typ in ("sequence", "and", "or"):
        raw = r.get("stages")
        if not isinstance(raw, list):
            return None
        stages = [c for s in raw if isinstance(s, dict) for c in [build_condition(s)] if c is not None]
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
        return single_from_cond(sym, c, reason, source, watchlist_id)

    # ── Single condition ──
    c = build_condition(r)
    if c is None:
        return None
    return single_from_cond(sym, c, reason, source, watchlist_id)


def single_from_cond(sym: str, c: dict, reason, source: str, watchlist_id) -> PriceAlert:
    if c["target_type"] == "gapmove":
        # No new columns (the monitor's SQLite has no ALTER path): a single
        # gapmove alert stores direction in gap_kind and min gap % in band_pct.
        return PriceAlert(
            symbol=sym, operator="", threshold=None, target_type="gapmove",
            indicator=None, indicator_period=None, indicator_timeframe=None,
            band_pct=c.get("gap_pct") or 0.0, gap_kind=c.get("direction"),
            reason=reason, source=source, watchlist_id=watchlist_id, active=True,
        )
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
SEQ_KEYWORDS = ("then", " after ", "once ", "followed by", "and then")


def has_seq_keyword(note: str) -> bool:
    n = f" {(note or '').lower()} "
    return any(k in n for k in SEQ_KEYWORDS)


def apply_sequence_backstop(rules: list, notes_by_symbol: dict[str, str]) -> list:
    groups: dict[str, list] = {}
    for r in rules:
        if isinstance(r, dict):
            groups.setdefault(str(r.get("symbol", "")).upper(), []).append(r)
    out: list = []
    for sym, grp in groups.items():
        has_compound = any(str(g.get("type", "")).lower() in ("sequence", "and") for g in grp)
        if (not has_compound) and has_seq_keyword(notes_by_symbol.get(sym, "")):
            stages, reason = [], None
            for g in grp:
                if str(g.get("type", "")).lower() in ("sequence", "and"):
                    continue
                if build_condition(g) is not None:            # only merge valid conditions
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


def _strip_contradictory(c: dict) -> dict:
    """The permissive structured-output grammar lets the model attach fields of
    one condition type to another. Only strip what would MISROUTE validation:
    gap_kind on a non-gap target (build_condition checks gap first, so a stray
    gap_kind turns an indicator stage into a gap), and condition fields on an
    explicit gap. Indicator fields on a "price" target are left alone — the
    validator's touch-recovery tolerance handles those better."""
    tgt = str(c.get("target") or c.get("target_type") or "").lower()
    if tgt in ("indicator", "price"):
        c.pop("gap_kind", None)
        c.pop("direction", None)
        c.pop("gap_pct", None)
    elif tgt == "gap":
        for k in ("indicator", "period", "timeframe", "threshold", "operator",
                  "direction", "gap_pct"):
            c.pop(k, None)
    elif tgt in ("gapmove", "gap_move"):
        for k in ("indicator", "period", "timeframe", "threshold", "operator", "gap_kind"):
            c.pop(k, None)
    return c


def _clean_values(d: dict) -> dict:
    return {k: v for k, v in d.items()
            if v is not None and not (isinstance(v, str) and v.strip().lower() in ("", "none", "null"))}


def normalize_llm_rule(r: dict, symbol: str) -> dict:
    """Structured-output rule → today's exact wire contract.

    The schema deliberately has no symbol field (per-symbol calls kill
    cross-symbol hallucination) so the symbol is stamped here. Strips null /
    "none" sentinels the grammar can produce, drops cross-type field pollution,
    maps type:"single" to the implicit single shape, and drops empty stages."""
    out = _clean_values(r)
    out["symbol"] = symbol.upper()
    if str(out.get("type") or "").lower() == "single":
        out.pop("type", None)
    if "stages" in out:
        stages = [s for s in out["stages"] if isinstance(s, dict) and s] if isinstance(out["stages"], list) else []
        stages = [_strip_contradictory(_clean_values(s)) for s in stages]
        stages = [s for s in stages if s]
        has_own_cond = any(out.get(k) is not None
                           for k in ("indicator", "threshold", "gap_kind", "direction"))
        if stages and str(out.get("type") or "").lower() in ("sequence", "and", "or"):
            out["stages"] = stages
        elif has_own_cond:
            # "single" with a complete top-level condition AND spurious stages
            # (often a hallucinated level from CONTEXT) — the top level wins.
            out.pop("stages", None)
        elif len(stages) == 1:
            # Observed malformation: a "single" with its condition nested in one
            # stage ("touch" on top, {sma, 200} in stages). Merge the stage up.
            for k, v in stages[0].items():
                out.setdefault(k, v)
            out.pop("stages", None)
        elif len(stages) >= 2:
            # "single" with multiple stages and no own condition — a compound.
            out["type"] = "sequence"
            out["stages"] = stages
        else:
            out.pop("stages", None)
    if str(out.get("type") or "").lower() not in ("sequence", "and", "or"):
        _strip_contradictory(out)
    return out
