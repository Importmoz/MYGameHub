FROM node:22-alpine

WORKDIR /app

COPY package.json server.js ./
COPY public ./public
COPY games ./games
RUN mkdir -p /app/data && chown -R node:node /app

USER node

ENV PORT=3000
ENV HOST=0.0.0.0

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
