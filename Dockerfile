FROM node:24-alpine
RUN npm install -g pnpm@11
WORKDIR /usr/src/app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .

CMD ["pnpm", "exec", "ng", "serve", "--host", "0.0.0.0", "--project", "lastfm-stats"]
