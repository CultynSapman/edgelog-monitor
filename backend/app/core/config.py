from pydantic_settings import BaseSettings
from functools import lru_cache


class Settings(BaseSettings):
    # Database
    DATABASE_URL: str = "postgresql+asyncpg://edgelog:edgelog_secret@db:5432/edgelog"

    # Security
    SECRET_KEY: str = "change_me"

    # Anthropic (legacy — no longer required if using Ollama)
    ANTHROPIC_API_KEY: str = ""

    # Ollama (local LLM)
    OLLAMA_BASE_URL: str = "http://host.docker.internal:11434"
    OLLAMA_MODEL: str = "qwen2.5:7b"

    # Writable dir for runtime state (e.g. provider quota counters). Docker-mounted.
    TOKENS_DIR: str = "/app/tokens"

    # Polygon / Massive API key (used directly by backend for research scanner)
    MASSIVE_API_KEY: str = ""

    # ── Multi-provider data chimera (env fallbacks; DB overrides take priority) ──
    ALPHAVANTAGE_API_KEY: str = ""   # 25 req/day, 5/min — options chains
    FINNHUB_API_KEY: str = ""        # 60 req/min — news, insiders, earnings, IPO, real-time WS
    FMP_API_KEY: str = ""            # 250 req/day — fundamentals, transcripts, institutional
    FRED_API_KEY: str = ""           # unlimited — macro/economic series
    TWELVE_DATA_API_KEY: str = ""    # 800 req/day, 8/min — technical indicators, quotes
    ALPACA_API_KEY: str = ""         # real-time IEX — candle gap-fill, quotes
    ALPACA_API_SECRET: str = ""
    BENZINGA_API_KEY: str = ""       # optional/commercial — options flow
    TRADIER_API_KEY: str = ""        # brokerage bearer token — real-time WS (100s of symbols) + quotes

    # ── Push notifications (price alerts) ────────────────────────────────────────
    NTFY_SERVER: str = "https://ntfy.sh"  # ntfy server base (self-host-able)
    NTFY_TOPIC: str = ""                   # ntfy topic to publish to (and subscribe on phone)
    NTFY_TOKEN: str = ""                   # optional bearer token for protected topics
    PUSHOVER_TOKEN: str = ""               # Pushover application token
    PUSHOVER_USER_KEY: str = ""            # Pushover user/group key
    PUSHOVER_ENCRYPTION_KEY: str = ""      # optional 64-hex 256-bit key → end-to-end encryption

    # ── Live tick recorder (background gap-fill / continuity buffer) ─────────────
    LIVE_RECORD_ENABLED: bool = True     # master switch for background recording
    LIVE_RECORD_CAP: int = 200           # max symbols kept warm in the background
    LIVE_RECORD_WINDOW_MIN: int = 20     # rolling buffer length per symbol (minutes)
    LIVE_RECORD_BUCKET_SEC: int = 1      # internal bar granularity (1 or 5)
    LIVE_VIEWED_TTL_MIN: int = 20        # keep a viewed symbol warm this long after last view

    # Data microservice (Node.js — Massive + dukascopy)
    DATA_SERVICE_URL: str = "http://data-service:3001"

    # ── Deployment role ─────────────────────────────────────────────────────────
    # "full"    = the complete app (research, LLM generation, live feed, evaluator).
    # "monitor" = slim always-on alerts box: alerts API + evaluator + bundled UI only,
    #             runs on embedded SQLite, no GPU/Ollama/feed/data-service.
    EDGELOG_ROLE: str = "full"
    # Shared bearer token the monitor requires on its alert endpoints (empty = open/local).
    ALERTS_API_TOKEN: str = ""

    # App
    ENVIRONMENT: str = "development"

    class Config:
        env_file = ".env"
        extra = "ignore"


@lru_cache()
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
