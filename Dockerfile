FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY . .
RUN npx prisma generate
RUN npm run build
# Surum kimligi: derlenmis kod + migration icerigi hash'i. Ayni imajdan calisan tum instance'lar
# ayni degeri gorur (bkz. src/core/http/app-version.ts); kod degismedikce degismez.
RUN find dist prisma -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16 > BUILD_ID

# PDF export (dashboard-pdf.service.ts, quote-pdf.service.ts vb.) yalnizca headless Chromium
# kullanir; uc tarayiciyi iceren Playwright imaji yerine sadece headless shell + OS bagimliliklari
# kurulur. fonts-noto-core: PDF'lerde TL isaretinin duzgun cizilmesi icin. Tarayici surumu, package-lock'taki playwright surumuyle otomatik eslesir.
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --ignore-scripts \
  && npx playwright install --with-deps --only-shell chromium \
  && apt-get install -y --no-install-recommends fonts-noto-core \
  && npm cache clean --force \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/dist ./dist
COPY --from=build /app/BUILD_ID ./BUILD_ID
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/node_modules/@prisma ./node_modules/@prisma

EXPOSE 3011
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/src/main.js"]
