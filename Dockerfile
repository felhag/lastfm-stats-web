FROM node:24-alpine AS build
ARG PROJECT=lastfm-stats
RUN npm install -g pnpm@11
WORKDIR /usr/src/app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm exec ng build --configuration production --project "${PROJECT}"
# Point the app at the last.fm proxy in the nginx config instead of api.lastfmstats.com.
RUN sed -i 's|</head>|<meta name="lastfm-api-url" content="/2.0/"></head>|' "dist/${PROJECT}/browser/index.html"

FROM nginx:alpine
ARG PROJECT=lastfm-stats
# Keep startup output short: only where the app is served, plus warnings and errors.
ENV NGINX_ENTRYPOINT_QUIET_LOGS=1
RUN sed -i 's/ notice;/ warn;/' /etc/nginx/nginx.conf
COPY --chmod=755 <<'EOF' /docker-entrypoint.d/99-urls.sh
#!/bin/sh
echo "  ➜  Local:   http://localhost:4200/"
echo "  ➜  Network: http://$(hostname -i):4200/"
EOF
COPY docker/default.conf.template /etc/nginx/templates/
COPY --from=build /usr/src/app/dist/${PROJECT}/browser /usr/share/nginx/html
EXPOSE 4200
