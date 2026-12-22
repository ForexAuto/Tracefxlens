import os
import time
from collections import defaultdict, deque
from typing import Any

import numpy as np
import pandas as pd
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from smartmoneyconcepts import smc

app = FastAPI(title="TraceFX Python SMC Engine", version="1.0.0")
API_TOKEN = os.environ.get("SMC_API_TOKEN", "")
request_times: dict[str, deque[float]] = defaultdict(deque)

class Candle(BaseModel):
    open: float
    high: float
    low: float
    close: float
    volume: float = 1.0

class AnalysisRequest(BaseModel):
    candles: list[Candle] = Field(min_length=20, max_length=1500)
    swing_length: int = Field(default=10, ge=2, le=100)
    liquidity_range_percent: float = Field(default=0.01, gt=0, le=0.1)

def clean_rows(frame: pd.DataFrame) -> list[dict[str, Any]]:
    rows = []
    for row in frame.to_dict(orient="records"):
        clean = {}
        for key, value in row.items():
            if value is None or pd.isna(value):
                clean[key] = None
            elif isinstance(value, (np.integer,)):
                clean[key] = int(value)
            elif isinstance(value, (np.floating,)):
                clean[key] = float(value)
            else:
                clean[key] = value
        rows.append(clean)
    return rows

@app.get("/health")
def health():
    return {"ok": True, "engine": "smartmoneyconcepts", "version": smc.__version__}

@app.post("/analyze")
def analyze(payload: AnalysisRequest, authorization: str | None = Header(default=None)):
    # Public test endpoint: enforce a modest per-client rate limit while the
    # app's server-side proxy calls it. No broker credentials or user data needed.
    client_key = "shared-test"
    now = time.time()
    recent = request_times[client_key]
    while recent and now - recent[0] > 60:
        recent.popleft()
    if len(recent) >= 30:
        raise HTTPException(status_code=429, detail="Rate limit exceeded; retry in one minute")
    recent.append(now)
    rows = [c.model_dump() for c in payload.candles]
    frame = pd.DataFrame(rows, columns=["open", "high", "low", "close", "volume"])
    if not np.isfinite(frame.to_numpy(dtype=float)).all():
        raise HTTPException(status_code=422, detail="Candle values must be finite")
    invalid = (frame["high"] < frame[["open", "close", "low"]].max(axis=1)) | (frame["low"] > frame[["open", "close", "high"]].min(axis=1))
    if invalid.any():
        raise HTTPException(status_code=422, detail="Invalid OHLC candle ranges")
    try:
        swings = smc.swing_highs_lows(frame, swing_length=payload.swing_length)
        structure = smc.bos_choch(frame, swings, close_break=True)
        fvgs = smc.fvg(frame, join_consecutive=True)
        blocks = smc.ob(frame, swings, close_mitigation=True)
        liquidity = smc.liquidity(frame, swings, range_percent=payload.liquidity_range_percent)
        return {
            "engine": "smartmoneyconcepts",
            "version": smc.__version__,
            "candleCount": len(frame),
            "lookaheadBars": payload.swing_length,
            "swings": clean_rows(swings),
            "structure": clean_rows(structure),
            "fvgs": clean_rows(fvgs),
            "orderBlocks": clean_rows(blocks),
            "liquidity": clean_rows(liquidity),
        }
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"SMC analysis failed: {type(exc).__name__}") from exc
