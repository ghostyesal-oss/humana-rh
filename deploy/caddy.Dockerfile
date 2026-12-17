FROM caddy:2.8-alpine
RUN apk add --no-cache nodejs
COPY deploy/Caddyfile.selfhost /etc/caddy/Caddyfile
COPY deploy/Caddyfile.preprod /etc/caddy/Caddyfile.preprod
COPY deploy/caddy-entrypoint.sh /entrypoint.sh
COPY scripts/generate-config.mjs /opt/humana-config/generate-config.mjs
COPY scripts/stamp-assets.mjs /opt/humana-config/stamp-assets.mjs
COPY web /srv/web
COPY js /srv/js
COPY css /srv/css
COPY pages /srv/pages
COPY assets /srv/assets
RUN node /opt/humana-config/stamp-assets.mjs --root /srv
RUN chmod +x /entrypoint.sh
EXPOSE 80 443
ENTRYPOINT ["/entrypoint.sh"]
