# Single self-contained EdgeLog "alerts monitor": API + bundled web UI + embedded SQLite.
# No Postgres / Ollama / data-service.  Build:  docker compose up -d --build

# ── Stage 1: build the monitor web UI (Alerts + Settings only) ──
FROM node:20-alpine AS ui
WORKDIR /ui
COPY frontend/package*.json ./
RUN npm install
COPY frontend/ ./
ENV VITE_MONITOR_MODE=true
ENV VITE_API_URL=
# Bundle with Vite/esbuild directly (transpile-only) — `npm run build` also runs tsc,
# which trips on pre-existing type errors in unrelated research components.
RUN npx vite build

# ── Stage 2: backend + bundled UI, embedded SQLite ──
FROM python:3.12-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends gcc libpq-dev curl \
    && rm -rf /var/lib/apt/lists/*
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ .
COPY --from=ui /ui/dist /app/static

ENV EDGELOG_ROLE=monitor
ENV DATABASE_URL=sqlite+aiosqlite:////data/edgelog.db
RUN mkdir -p /data
VOLUME /data
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
