FROM node:24-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
RUN mkdir -p /app/data
ENV PORT=3000 DB_PATH=/app/data/tsugihagi.db
EXPOSE 3000
CMD ["node", "server.js"]
