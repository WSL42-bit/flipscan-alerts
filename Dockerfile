FROM node:22-slim

# Chromium voor de Vinted scraper en de deal-video (Puppeteer), ffmpeg voor de video
RUN apt-get update && apt-get install -y \
    chromium ffmpeg fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 libcups2 libdbus-1-3 \
    libdrm2 libgbm1 libgtk-3-0 libnspr4 libnss3 libx11-xcb1 libxcomposite1 libxdamage1 libxrandr2 xdg-utils \
    --no-install-recommends && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_DOWNLOAD=true
ENV NODE_ENV=production

WORKDIR /app
# Eerst alleen de pakketlijst: zolang die niet verandert hergebruikt Docker deze laag
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .

EXPOSE 8080
CMD ["node", "index.js"]
