import base64
import io
import os
import secrets
import threading
import wave
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from piper_tts import PiperVoice, SynthesisConfig

MODEL_PATH = Path(os.environ.get("PIPER_MODEL", "/opt/piper/jarvis-high.onnx"))
CONFIG_PATH = Path(os.environ.get("PIPER_CONFIG", "/opt/piper/jarvis-high.onnx.json"))
API_TOKEN = os.environ.get("PIPER_API_TOKEN", "").strip()
OUTPUT_RATE = 24000
MAX_TEXT_LENGTH = 2800
SYNTHESIS_CONFIG = SynthesisConfig(
    noise_scale=0.667,
    length_scale=1.0,
    noise_w_scale=0.8,
    normalize_audio=True,
)

voice_model: PiperVoice | None = None
synthesis_lock = threading.Lock()


@asynccontextmanager
async def lifespan(app: FastAPI):
    global voice_model
    if not MODEL_PATH.is_file() or not CONFIG_PATH.is_file():
        raise RuntimeError("Piper ONNX model or configuration file is missing.")
    # Load the ONNX session once when the container starts, not for every request.
    voice_model = PiperVoice.load(str(MODEL_PATH))
    yield
    voice_model = None


app = FastAPI(title="TraceFX Piper TTS", docs_url=None, redoc_url=None, lifespan=lifespan)


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)


@app.get("/healthz")
def healthz():
    ready = (
        MODEL_PATH.is_file()
        and CONFIG_PATH.is_file()
        and voice_model is not None
    )
    return {
        "status": "ok" if ready else "not_ready",
        "engine": "piper",
        "voice": "en_GB-jarvis-high",
        "model_ready": ready,
        "model_loaded": voice_model is not None,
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
    if voice_model is None:
        raise HTTPException(status_code=503, detail="Piper voice model is still loading.")

    # Piper's ONNX session is shared and synthesis is CPU-bound. Keep it single-flight
    # rather than allowing concurrent requests to exhaust the small Render instance.
    if not synthesis_lock.acquire(blocking=False):
        raise HTTPException(
            status_code=429,
            detail="Piper is already preparing another narration. Please try again shortly.",
        )

    try:
        wav_buffer = io.BytesIO()
        with wave.open(wav_buffer, "wb") as wav_file:
            voice_model.synthesize_wav(text, wav_file, syn_config=SYNTHESIS_CONFIG)
        wav_buffer.seek(0)

        with wave.open(wav_buffer, "rb") as wav:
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
    except HTTPException:
        raise
    except Exception as error:
        # Avoid returning internal paths or stack traces to the caller.
        raise HTTPException(status_code=502, detail=f"Piper synthesis failed: {str(error)[:300]}")
    finally:
        synthesis_lock.release()
