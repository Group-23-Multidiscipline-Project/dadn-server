FROM node:24-alpine AS builder
RUN corepack enable

RUN apk add --no-cache python3 make g++ linux-headers

WORKDIR /usr/src/app

# Khai báo biến môi trường CI để tắt các câu hỏi tương tác (Yes/No) của pnpm
ENV CI=true

COPY package.json pnpm-lock.yaml ./

RUN pnpm install --config.strict-dep-builds=false

COPY . .

RUN pnpm run build

FROM node:24-alpine AS runner
RUN corepack enable

RUN apk add --no-cache python3 make g++ linux-headers

WORKDIR /usr/src/app

# Bổ sung ENV CI ở đây để đảm bảo an toàn cho quá trình cài đặt production
ENV CI=true

COPY package.json pnpm-lock.yaml ./

RUN pnpm install --prod --config.strict-dep-builds=false

COPY --from=builder /usr/src/app/dist ./dist
COPY scripts/make-cert.js ./scripts/make-cert.js

RUN chown -R node:node /usr/src/app

USER node

EXPOSE 3000
EXPOSE 4433/tcp
EXPOSE 4433/udp

CMD ["sh", "-c", "pnpm webtransport:cert && node dist/main"]