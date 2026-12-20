FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends curl

FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /app /app
HEALTHCHECK CMD curl -f http://localhost:3000/ || exit 1
CMD ["node", "index.js"]
