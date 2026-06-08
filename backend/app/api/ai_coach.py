import json
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc
from pydantic import BaseModel
from typing import Optional

from app.core.database import get_db
from app.core.ollama import ollama_chat
from app.models.trade import Trade

router = APIRouter()


class CoachRequest(BaseModel):
    question: str
    context_days: int = 30


class CoachResponse(BaseModel):
    answer: str
    tokens_used: Optional[int] = None


@router.post("/coach", response_model=CoachResponse)
async def ask_coach(req: CoachRequest, db: AsyncSession = Depends(get_db)):
    """AI trading coach powered by a local Ollama model."""

    result = await db.execute(
        select(Trade)
        .where(Trade.net_pnl.isnot(None))
        .order_by(desc(Trade.entry_time))
        .limit(100)
    )
    trades = result.scalars().all()

    if not trades:
        return CoachResponse(
            answer="No trade data found yet. Import some trades first and I can start coaching you!"
        )

    total_pnl = sum(t.net_pnl for t in trades)
    winners   = [t for t in trades if t.net_pnl > 0]
    losers    = [t for t in trades if t.net_pnl <= 0]
    win_rate  = len(winners) / len(trades) * 100 if trades else 0
    avg_win   = sum(t.net_pnl for t in winners) / len(winners) if winners else 0
    avg_loss  = sum(t.net_pnl for t in losers)  / len(losers)  if losers  else 0

    trade_lines = [
        f"{t.entry_time.date()} | {t.symbol} | {t.asset_type} | {t.side} | "
        f"entry={t.entry_price} exit={t.exit_price} | pnl=${t.net_pnl:.2f} | "
        f"setup={t.setup_type or 'none'} emotion={t.emotion_tag or 'none'} | "
        f"notes: {t.notes or ''}"
        for t in trades[:50]
    ]

    system_prompt = f"""You are an expert trading coach analyzing a trader's journal.
Be specific, direct, and data-driven. Reference actual trades when relevant.
Point out both strengths and weaknesses. Be concise — 3-5 sentences max unless a detailed breakdown is needed.

TRADER STATS (last {len(trades)} trades):
- Net P&L: ${total_pnl:.2f}
- Win rate: {win_rate:.1f}%
- Avg win: ${avg_win:.2f} | Avg loss: ${avg_loss:.2f}
- R:R ratio: {abs(avg_win / avg_loss):.2f if avg_loss != 0 else 'N/A'}

RECENT TRADES:
{chr(10).join(trade_lines)}
"""

    answer = await ollama_chat(system=system_prompt, user=req.question)
    return CoachResponse(answer=answer)


@router.get("/insights")
async def get_auto_insights(db: AsyncSession = Depends(get_db)):
    """Auto-generate 3 proactive insights from recent trading data."""

    result = await db.execute(
        select(Trade)
        .where(Trade.net_pnl.isnot(None))
        .order_by(desc(Trade.entry_time))
        .limit(50)
    )
    trades = result.scalars().all()

    if len(trades) < 5:
        return {"insights": [
            {"type": "info", "title": "Not enough data",
             "body": "Import at least 5 trades to get AI insights."}
        ]}

    trade_summary = "\n".join([
        f"{t.entry_time.date()} {t.entry_time.hour}:00 | {t.symbol} | {t.side} | "
        f"pnl=${t.net_pnl:.2f} | setup={t.setup_type or 'none'} | emotion={t.emotion_tag or 'none'}"
        for t in trades
    ])

    system_prompt = (
        "You analyze trading data and return exactly 3 insights as JSON.\n"
        "Return ONLY a JSON array, no markdown, no explanation.\n"
        'Each insight: {"type": "success"|"warning"|"info", "title": "short title", "body": "1-2 sentence insight"}\n'
        "Focus on: best/worst time windows, emotion patterns, setup performance, sizing discipline."
    )

    try:
        raw = await ollama_chat(
            system=system_prompt,
            user=f"Analyze these trades:\n{trade_summary}",
            json_mode=True,
        )
        insights = json.loads(raw)
    except HTTPException:
        return {"insights": []}
    except Exception:
        insights = [{"type": "info", "title": "Analysis ready", "body": raw[:200]}]

    return {"insights": insights}
