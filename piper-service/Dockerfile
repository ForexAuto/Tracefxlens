FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIPER_MODEL=/opt/piper/jarvis-high.onnx \
    PIPER_CONFIG=/opt/piper/jarvis-high.onnx.json

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl espeak-ng libespeak-ng1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

RUN mkdir -p /opt/piper \
    && curl -fL --retry 3 --retry-delay 2 \
      https://huggingface.co/jgkawell/jarvis/resolve/main/en/en_GB/jarvis/high/jarvis-high.onnx \
      -o /opt/piper/jarvis-high.onnx \
    && curl -fL --retry 3 --retry-delay 2 \
      https://huggingface.co/jgkawell/jarvis/resolve/main/en/en_GB/jarvis/high/jarvis-high.onnx.json \
      -o /opt/piper/jarvis-high.onnx.json

COPY app.py .

RUN useradd --create-home --uid 10001 piper \
    && chown -R piper:piper /app /opt/piper
USER piper

EXPOSE 10000
CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT:-10000} --workers 1"]
