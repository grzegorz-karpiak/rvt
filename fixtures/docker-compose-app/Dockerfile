FROM debian:bookworm-slim
WORKDIR /app
COPY package.json .
COPY dist ./dist
RUN apt-get update && apt-get install -y --no-install-recommends curl
EXPOSE 3000
HEALTHCHECK CMD curl -f http://localhost:3000/ || exit 1
CMD ["node", "dist/index.js"]
