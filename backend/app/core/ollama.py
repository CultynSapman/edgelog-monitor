"""
Shared helper for calling a local Ollama instance.
Uses Ollama's native /api/chat endpoint (not the OpenAI-compat shim)
so `format: "json"` works reliably for structured output.
"""
import httpx
from fastapi import HTTPException

from app.core.config import settings


async def ollama_chat(system: str, user: str, json_mode: bool = False) -> str:
    """
    Send a chat request to Ollama and return the assistant's text.

    Raises HTTPException(503) if Ollama is unreachable.
    Raises HTTPException(502) on any other Ollama error.
    """
    if not settings.OLLAMA_BASE_URL:
        raise HTTPException(status_code=503, detail="OLLAMA_BASE_URL not configured")

    payload: dict = {
        "model": settings.OLLAMA_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user",   "content": user},
        ],
        "stream": False,
    }
    if json_mode:
        payload["format"] = "json"

    try:
        async with httpx.AsyncClient(timeout=120) as client:
            resp = await client.post(
                f"{settings.OLLAMA_BASE_URL}/api/chat",
                json=payload,
            )
        resp.raise_for_status()
    except httpx.ConnectError:
        raise HTTPException(
            status_code=503,
            detail=f"Cannot reach Ollama at {settings.OLLAMA_BASE_URL}. Is it running?",
        )
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Ollama error {exc.response.status_code}: {exc.response.text[:300]}",
        )

    data = resp.json()
    return data["message"]["content"]
