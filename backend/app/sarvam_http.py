"""Shared provider connection pool and content-free stage timings."""
import logging
import os
from contextlib import asynccontextmanager
from time import perf_counter

import httpx

logger = logging.getLogger("uvicorn.error")
timing_enabled = os.getenv("ROOM_TIMING", "").lower() == "true"


@asynccontextmanager
async def sarvam_lifespan(app):
    async with httpx.AsyncClient() as client:
        app.state.sarvam_client = client
        yield


async def post_sarvam(request, stage, url, **kwargs):
    started = perf_counter()
    try:
        return await request.app.state.sarvam_client.post(url, **kwargs)
    finally:
        if timing_enabled:
            logger.info("sarvam_timing stage=%s elapsed_ms=%d", stage, round((perf_counter() - started) * 1000))
