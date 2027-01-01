FROM node:24-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN python3 -I scripts/generate_tones.py && npm run build

FROM node:24-bookworm-slim AS web
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node /data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package*.json ./
COPY server/src ./server/src
COPY shared ./shared
USER node
CMD ["node", "--import", "tsx", "server/src/index.ts"]

FROM python:3.12-slim AS inference
WORKDIR /worker
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libsndfile1 && rm -rf /var/lib/apt/lists/*
COPY inference/requirements-core.txt .
RUN python -m pip install --no-cache-dir -r requirements-core.txt
COPY inference/app ./app
ENV PYTHONDONTWRITEBYTECODE=1
USER 65534:65534
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1"]
