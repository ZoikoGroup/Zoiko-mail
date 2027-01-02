FROM node:22-bookworm-slim AS build
WORKDIR /app
# The search model runs on the CPU; without this, npm also fetches GPU files.
ENV ONNXRUNTIME_NODE_INSTALL=skip
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
# The wordmark the invitation email attaches inline. Not compiled, so it has
# to be carried across explicitly or the email falls back to a text wordmark.
COPY assets ./assets
# The public chatbot's search model and voice: fixed revisions, checked by digest.
COPY scripts/fetch-search-model.mjs ./scripts/
RUN node scripts/fetch-search-model.mjs
# Supply a dummy DATABASE_URL so prisma generate succeeds during image build
RUN DATABASE_URL="postgresql://zoiko:zoiko@localhost:5432/zoiko_mail" npm run db:generate && npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV ONNXRUNTIME_NODE_INSTALL=skip
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
COPY --from=build /app/assets ./assets
COPY --from=build /app/models ./models
# The runtime `npm ci` above installs a fresh node_modules without the generated
# Prisma client, so carry over the client produced by the build stage.
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
RUN mkdir -p /app/storage/attachments /app/storage/exports && chown -R node:node /app
USER node
EXPOSE 5000
CMD ["sh", "-c", "npm run db:migrate:deploy && npm start"]
