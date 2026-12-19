# Only the private output of pack.mjs is an acceptable build context.
FROM node:24-bookworm-slim AS node
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    R56_PYTHON=/usr/local/bin/python3 R56_ZIP=/app/runtime.zip R56_BUNDLE=runtime
RUN pip install --only-binary=:all: --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 \
 && pip install --only-binary=:all: numpy==2.5.5
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=node /app/node_modules ./node_modules
COPY scripts ./scripts
COPY web_starter/static/r56-editor.mjs ./web_starter/static/
COPY runtime.zip server.mjs ./
USER 65534:65534
RUN node --input-type=module -e "import { runMemberReview } from './scripts/r56-service.mjs'; const r=await runMemberReview({text:'오늘은 맑은 날입니다.',genre:'general',required:[]}); if(r.analysis.rank56Calls!==1)process.exit(1)"
CMD ["node","server.mjs"]
