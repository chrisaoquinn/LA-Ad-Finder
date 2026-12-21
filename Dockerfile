FROM apify/actor-node-playwright-chrome:24-1.60.0-slim

COPY --chown=myuser:myuser package*.json ./
RUN npm install --omit=dev --omit=optional

COPY --chown=myuser:myuser . ./
