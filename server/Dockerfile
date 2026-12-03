FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY src ./src
COPY public ./public

ENV PORT=7801
EXPOSE 7801

CMD ["node", "src/index.js"]
