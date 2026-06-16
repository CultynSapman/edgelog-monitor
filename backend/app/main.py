import logging
import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.responses import FileResponse
from contextlib import asynccontextmanager
from sqlalchemy import text
from sqlalchemy.engine import make_url

logger = logging.getLogger(__name__)

from app.core.config import settings
from app.core.database import engine, Base
from app.api import trades, journal, analytics, ai_coach, replay, daily_notes, screenshots, chart_studies, watchlist, research, glossary
from app.api import settings as settings_api
from app.api import intelligence, stream, alerts
from app.services import provider_router
from app.services.live_feed import feed
from app.services.alert_evaluator import evaluator
from app.services.warm_set import warm_set
from app.models.price_alert import PriceAlert  # noqa: F401 — register table for create_all
from app.models.api_key import ApiKeyConfig    # noqa: F401 — register table for create_all

# "monitor" = slim always-on alerts box (alerts API + evaluator + bundled UI on SQLite);
# "full" (default) = the complete app. See app/core/config.py.
IS_MONITOR = settings.EDGELOG_ROLE == "monitor"
# Where the bundled SPA is copied in the monitor image (Dockerfile.monitor).
_SPA_DIR = "/app/static"


# Idempotent schema patches for changes create_all can't apply to existing tables
# (create_all only creates missing tables; it never ALTERs an existing one).
# Each statement is safe to run on every startup and on a fresh database.
_SCHEMA_PATCHES = [
    # Phase 2 — multiple named watchlists: add the list FK + relax target_date.
    "ALTER TABLE watchlist_items ADD COLUMN IF NOT EXISTS watchlist_id UUID",
    "ALTER TABLE watchlist_items ALTER COLUMN target_date DROP NOT NULL",
    # Seed the singleton 'Daily' list, then attach any orphaned (pre-existing) items.
    """INSERT INTO watchlists (id, name, kind, position)
       SELECT gen_random_uuid(), 'Daily', 'daily', 0
       WHERE NOT EXISTS (SELECT 1 FROM watchlists WHERE kind = 'daily')""",
    """UPDATE watchlist_items
       SET watchlist_id = (SELECT id FROM watchlists WHERE kind = 'daily' LIMIT 1)
       WHERE watchlist_id IS NULL""",
    # Indicator-relative price alerts: add columns + relax threshold.
    "ALTER TABLE price_alerts ALTER COLUMN threshold DROP NOT NULL",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS target_type VARCHAR(12) NOT NULL DEFAULT 'price'",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS indicator VARCHAR(12)",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS indicator_period INTEGER",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS indicator_timeframe VARCHAR(12)",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS band_pct DOUBLE PRECISION DEFAULT 0.1",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS last_level DOUBLE PRECISION",
    # Compound (multi-stage sequence / AND) alerts.
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS combine VARCHAR(12)",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS stages JSONB",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS current_stage INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS awaiting_cross BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS notify_steps BOOLEAN NOT NULL DEFAULT TRUE",
    # Live tick recorder — per-watchlist "keep streaming in the background" toggle.
    "ALTER TABLE watchlists ADD COLUMN IF NOT EXISTS live BOOLEAN NOT NULL DEFAULT FALSE",
    # Gap-zone (Drendel support/resistance gap) alert target.
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS gap_kind VARCHAR(12)",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS gap_top DOUBLE PRECISION",
    "ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS gap_bottom DOUBLE PRECISION",
]


# Monitor data-persistence self-check (surfaced via /health). Populated at startup
# BEFORE the schema is created, so we can tell a fresh DB from an existing one.
_monitor_persist: dict = {}


def _check_persistence() -> dict:
    """Detect whether the monitor's SQLite DB persisted across this container start.
    A 'fresh' DB on anything but a first install means the /data volume is not mapped
    to durable storage — the silent cause of losing alerts + API keys on every update."""
    info: dict = {}
    try:
        db_path = make_url(settings.DATABASE_URL).database or ""
        info["db_path"] = db_path
        existed = bool(db_path) and os.path.exists(db_path) and os.path.getsize(db_path) > 0
        info["db_existed"] = existed
        data_dir = os.path.dirname(db_path) or "/"
        info["data_mounted"] = os.path.ismount(data_dir)
        if not existed:
            logger.warning(
                "MONITOR DATA WARNING: '%s' did not exist at startup — running on an EMPTY "
                "database. If this is not a first install, your '%s' volume is NOT persisting "
                "across updates. Map the container path '%s' to a host folder "
                "(e.g. /mnt/user/appdata/edgelog-monitor) so alerts and API keys survive a rebuild.",
                db_path, data_dir, data_dir,
            )
    except Exception as exc:  # noqa: BLE001
        info["error"] = str(exc)
    return info


@asynccontextmanager
async def lifespan(app: FastAPI):
    if IS_MONITOR:
        # Slim monitor: only the alerts + api_keys tables; a fresh SQLite file already has the
        # full schema from the models, so the Postgres-only ALTER patches are skipped there.
        _monitor_persist.update(_check_persistence())   # before create_all — detects a fresh DB
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all,
                                tables=[PriceAlert.__table__, ApiKeyConfig.__table__])
            if engine.dialect.name != "sqlite":
                for stmt in _SCHEMA_PATCHES:
                    await conn.execute(text(stmt))
        evaluator.start()           # the only background worker the monitor runs
        yield
        await evaluator.stop()
        await engine.dispose()
        return

    # ── Full app ──
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        for stmt in _SCHEMA_PATCHES:
            await conn.execute(text(stmt))
    provider_router.load_quotas()
    feed.start()
    evaluator.start()
    warm_set.start()
    yield
    # Shutdown
    await warm_set.stop()
    await evaluator.stop()
    await feed.stop()
    provider_router.flush_quotas()
    await engine.dispose()


app = FastAPI(
    title="EdgeLog API",
    description="Self-hosted trading journal backend",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:80", "http://localhost"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

if IS_MONITOR:
    # Slim surface: alert monitoring + key/notification settings only.
    app.include_router(alerts.router,       prefix="/api/alerts",   tags=["alerts"])
    app.include_router(settings_api.router, prefix="/api/settings", tags=["settings"])
else:
    app.include_router(trades.router,       prefix="/api/trades",       tags=["trades"])
    app.include_router(journal.router,      prefix="/api/journal",      tags=["journal"])
    app.include_router(analytics.router,    prefix="/api/analytics",    tags=["analytics"])
    app.include_router(ai_coach.router,     prefix="/api/ai",           tags=["ai"])
    app.include_router(replay.router,       prefix="/api/replay",       tags=["replay"])
    app.include_router(daily_notes.router,  prefix="/api/daily-notes",  tags=["daily-notes"])
    app.include_router(screenshots.router,    prefix="/api/screenshots",    tags=["screenshots"])
    app.include_router(chart_studies.router,  prefix="/api/studies",        tags=["studies"])
    app.include_router(watchlist.router,      prefix="/api/watchlist",      tags=["watchlist"])
    app.include_router(research.router,       prefix="/api/research",       tags=["research"])
    app.include_router(glossary.router,       prefix="/api/glossary",       tags=["glossary"])
    app.include_router(settings_api.router,   prefix="/api/settings",       tags=["settings"])
    app.include_router(intelligence.router,   prefix="/api/intelligence",   tags=["intelligence"])
    app.include_router(stream.router,         prefix="/api/intelligence",   tags=["intelligence"])
    app.include_router(alerts.router,         prefix="/api/alerts",         tags=["alerts"])


@app.get("/health")
async def health():
    out = {"status": "ok", "version": "1.0.0", "role": settings.EDGELOG_ROLE}
    if IS_MONITOR:
        # Lets the main app / a quick curl see if the DB persisted (db_existed=false
        # right after an update ⇒ the /data volume isn't mapped to durable storage).
        out["persistence"] = _monitor_persist
    return out


# Monitor image serves its own bundled web UI (SPA). Registered LAST so /api/* + /health win.
if IS_MONITOR and os.path.isdir(_SPA_DIR):
    _assets = os.path.join(_SPA_DIR, "assets")
    if os.path.isdir(_assets):
        app.mount("/assets", StaticFiles(directory=_assets), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str):
        candidate = os.path.join(_SPA_DIR, full_path)
        if full_path and os.path.isfile(candidate):
            return FileResponse(candidate)
        return FileResponse(os.path.join(_SPA_DIR, "index.html"))   # SPA client-route fallback
