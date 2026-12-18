FROM node:24-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends antiword poppler-utils poppler-data tesseract-ocr tesseract-ocr-chi-sim unzip apksigner aapt \
    && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    apt-get -o Acquire::Retries=3 update \
    && apt-get -o Acquire::Retries=3 install -y --no-install-recommends libreoffice-writer fonts-noto-cjk python3-pil \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force \
    && mkdir -p /var/lib/moumou/attachments \
    && chmod 0700 /var/lib/moumou/attachments \
    && chown -R node:node /var/lib/moumou
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN date -u '+%Y-%m-%dT%H:%M:%SZ' > src/software-release-at.txt
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
