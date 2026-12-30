FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production SIDEDOOR_HOST=0.0.0.0 SIDEDOOR_HOME=/data SIDEDOOR_FUNNEL_POLL_MS=0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bin ./bin
COPY src ./src
COPY public ./public
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4600 4601
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:4600/__sd/api/health || exit 1
ENTRYPOINT ["node", "bin/sidedoor.js"]
