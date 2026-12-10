# The demo, as one container: the client app (through Vite), the rooms API and signaling on PORT.
# Set TOKEN_SECRET so room links survive a restart, and __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS
# to the public host name, or Vite's dev server answers 403 to it.
FROM node:22-slim
RUN mkdir /app && chown node:node /app
WORKDIR /app
USER node
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node protocol/package.json protocol/
COPY --chown=node:node server/package.json server/
COPY --chown=node:node lib/package.json lib/
COPY --chown=node:node client/package.json client/
COPY --chown=node:node demo/package.json demo/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY --chown=node:node . .
ENV PORT=5180
EXPOSE 5180
CMD ["npm", "run", "dev", "--workspace=demo"]
