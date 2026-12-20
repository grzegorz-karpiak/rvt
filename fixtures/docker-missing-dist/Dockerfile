FROM node:22 AS build
WORKDIR /app
COPY . .
RUN npm run build

FROM node:22
WORKDIR /app
COPY package.json .
CMD ["node", "dist/index.js"]
