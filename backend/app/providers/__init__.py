"""Data provider adapters for the multi-provider chimera.

Each module exposes::

    async def fetch(data_type: str, *, db: AsyncSession, **kwargs) -> dict | list | None

Returning a normalized payload (per the shared schemas in the plan), or ``None``
when the provider can't fulfill the request (missing key, HTTP/parse error,
premium gate, or quota/rate failure). The provider_router maps data_type →
ordered provider list and falls through on ``None``.
"""
