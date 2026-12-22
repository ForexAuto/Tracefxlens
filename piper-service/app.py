import base64
import os
import secrets
import subprocess
import tempfile
import threading
import wave
from pathlib import Path

import numpy as np
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

MODEL_PATH = Path(os.environ.get("PIPER_MODEL", "/opt/piper/jarvis-high.onnx"))
CONFIG_PATH = Path(os.environ.get("PIPER_CONFIG", "/opt/piper/jarvis-high.onnx.json"))
API_TOKEN = os.environ.get("PIPER_API_TOKEN", "").strip()
OUTPUT_RATE = 24000
MAX_TEXT_LENGTH = 3200
synthesis_lock = threading.Lock()

app = FastAPI(title="TraceFX Piper TTS", docs_url=None, redoc_url=None)


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)


@app.get("/healthz")
def healthz():
    ready = MODEL_PATH.is_file() and CONFIG_PATH.is_file() and bool(API_TOKEN)
    return {
        "status": "ok" if ready else "not_ready",
        "engine": "piper",
        "voice": "en_GB-jarvis-high",
        "model_ready": MODEL_PATH.is_file() and CONFIG_PATH.is_file(),
        "auth_configured": bool(API_TOKEN),
    }


@app.post("/synthesize")
def synthesize(payload: SynthesisRequest, authorization: str | None = Header(default=None)):
    if not API_TOKEN:
        raise HTTPException(status_code=503, detail="Piper service authentication is not configured.")

    supplied = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not secrets.compare_digest(supplied, API_TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized.")

    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text is required.")
    if len(text) > MAX_TEXT_LENGTH:
        raise HTTPException(status_code=413, detail="Narration is too long.")
    if not MODEL_PATH.is_file() or not CONFIG_PATH.is_file():
        raise HTTPException(status_code=503, detail="Piper voice model is unavailable.")

    if not synthesis_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Piper is already synthesizing another narration. Try again shortly.")

    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(prefix="tracefx-piper-", suffix=".wav", delete=False) as temp:
            temp_path = Path(temp.name)

        result = subprocess.run(
            [
                "piper",
                "--model", str(MODEL_PATH),
                "--config", str(CONFIG_PATH),
                "--output_file", str(temp_path),
                "--noise_scale", "0.667",
                "--length_scale", "1.0",
                "--noise_w", "0.8",
            ],
            input=text,
            text=True,
            capture_output=True,
            timeout=50,
            check=False,
        )
        if result.returncode != 0 or not temp_path.exists() or temp_path.stat().st_size <= 44:
            detail = (result.stderr or "Piper did not produce audio.")[-1000:]
            raise HTTPException(status_code=502, detail=detail)

        with wave.open(str(temp_path), "rb") as wav:
            if wav.getnchannels() != 1 or wav.getsampwidth() != 2:
                raise HTTPException(status_code=502, detail="Piper returned an unsupported audio format.")
            source_rate = wav.getframerate()
            pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32)

        if pcm.size == 0 or source_rate <= 0:
            raise HTTPException(status_code=502, detail="Piper returned empty audio.")

        if source_rate != OUTPUT_RATE:
            output_length = max(1, round(pcm.size * OUTPUT_RATE / source_rate))
            source_positions = np.arange(pcm.size, dtype=np.float64)
            target_positions = np.arange(output_length, dtype=np.float64) * source_rate / OUTPUT_RATE
            pcm = np.interp(target_positions, source_positions, pcm)

        output_pcm = np.clip(np.rint(pcm), -32768, 32767).astype("<i2").tobytes()
        return {
            "audio": base64.b64encode(output_pcm).decode("ascii"),
            "mimeType": f"audio/pcm;rate={OUTPUT_RATE}",
            "sampleRate": OUTPUT_RATE,
            "model": "piper-en_GB-jarvis-high",
        }
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Piper synthesis timed out. Try a shorter narration.")
    finally:
        if temp_path:
            temp_path.unlink(missing_ok=True)
        synthesis_lock.release()
