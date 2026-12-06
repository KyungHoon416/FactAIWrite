# Built from the verified runtime bundle (scripts/package_local_release.py),
# never from the repository root. See deploy/cloudrun/deploy.sh.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HWT_DEPLOYMENT=hosted

WORKDIR /app
COPY web_starter/requirements-lock.txt web_starter/requirements-lock.txt
# CPU-only torch wheel; the default index would pull CUDA packages.
RUN pip install --index-url https://download.pytorch.org/whl/cpu torch==2.10.0 \
 && pip install -r web_starter/requirements-lock.txt

COPY . .
RUN useradd --system --no-create-home hwt && chown -R root:root /app && chmod -R a-w /app
USER hwt

# One process: the gateway's limits and the generator slot are per process.
CMD exec uvicorn web_starter.app:app --host 0.0.0.0 --port "${PORT:-8080}" --no-access-log --workers 1
