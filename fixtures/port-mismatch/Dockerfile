FROM node:22
WORKDIR /app
COPY package.json .
COPY dist ./dist
EXPOSE 3000
CMD ["node", "dist/index.js"]
