FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src/ src/

# Pre-download embedding model into image so startup doesn't fetch from HuggingFace
ENV TRANSFORMERS_CACHE=/app/models
RUN node -e " \
  import('@huggingface/transformers').then(async (m) => { \
    m.env.cacheDir = '/app/models'; \
    await m.pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'fp32' }); \
    console.log('Model cached'); \
  })"

EXPOSE 3100
CMD ["node", "src/index.ts"]
