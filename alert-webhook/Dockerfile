FROM node:20-alpine
WORKDIR /app
COPY daylyx-alert-webhook.mjs ./daylyx-alert-webhook.mjs
ENV NODE_ENV=production
EXPOSE 9099
USER node
CMD ["node", "daylyx-alert-webhook.mjs"]
