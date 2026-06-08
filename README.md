# EdgeLog — Alerts Monitor

An always-on, GPU-less companion to the main EdgeLog app. It runs **only** the price-alert
monitoring side — the background evaluator + phone push — in **one self-contained container**
(API + web UI + embedded SQLite). No Postgres, no Ollama, no GPU.

Your computer (the full EdgeLog app) generates alerts with the LLM and **pushes** them here;
this box watches them 24/7 and notifies your phone even when your computer is off.

## What's inside
- `backend/` + `frontend/` — the EdgeLog codebase, booted in `EDGELOG_ROLE=monitor`.
- `Dockerfile` — multi-stage build (UI → bundled into the backend image).
- `docker-compose.yml` — one service, one SQLite volume, published on port **8080**.
- `.env.example` — the variables to fill in (your real `.env` is **gitignored**).

## Deploy on the server
1. **Create a PRIVATE GitHub repo** and push this folder.
2. On the server: `git clone <your-private-repo> && cd edgelog-monitor`
3. **Provide the keys** (the real `.env` is never in git). Either:
   - copy your prepared `.env` over: `scp .env user@server:~/edgelog-monitor/.env`, **or**
   - `cp .env.example .env` and fill it in (at minimum `SECRET_KEY`, `ALERTS_API_TOKEN`,
     `MASSIVE_API_KEY`/data keys, your push channel, and `TRADIER_API_KEY`).
4. `docker compose up -d --build`
5. Browse `http://<server-ip>:8080` → **Settings → Admin Token** → paste your
   `ALERTS_API_TOKEN` (the UI needs it to manage the protected API).

## Point your computer at it
On the main app: **Settings → Alerts Monitor Server** → enable, set
`http://<server-ip>:8080` + the same `ALERTS_API_TOKEN`, **Test connection**, Save.
Now "Generate alerts" and the Alerts page operate on the server.

## Notes
- **LAN-only**: pushing *new* alerts needs your computer on the same network; **phone
  notifications work anywhere** (the server calls ntfy/Pushover outbound).
- Keys can also be entered in the server's **Settings** UI (stored encrypted in its SQLite DB)
  instead of the `.env`.
- The evaluator runs during US regular trading hours (9:30–16:00 ET).
- Data lives in the `monitor_data` Docker volume (`/data/edgelog.db`); back it up by copying that file.
