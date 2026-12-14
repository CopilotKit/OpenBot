# Mastra, as a Bot. Bun and Mastra's own server, because Mastra serves its AG-UI route itself
# rather than handing back a handler to mount.
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b

WORKDIR /app
COPY agent-mastra/package.json agent-mastra/bun.lock ./
# Without the dev dependencies: the AG-UI bridge and client are for the tests, which dial this Bot
# as OpenBot does.
RUN bun install --frozen-lockfile --production

COPY shared/listen-port.ts /shared/listen-port.ts
COPY shared/model-call-policy.ts /shared/model-call-policy.ts
COPY shared/model-call-policy.json /shared/model-call-policy.json
COPY shared/model-pass.ts /shared/model-pass.ts
COPY shared/model-providers.ts /shared/model-providers.ts
COPY shared/model-providers.json /shared/model-providers.json
COPY shared/plan-reminder.ts /shared/plan-reminder.ts
COPY shared/reasoning-tags.ts /shared/reasoning-tags.ts
COPY shared/reasoning-tags.json /shared/reasoning-tags.json
COPY agent-mastra/src ./src

# Built at image time, not at start: `mastra start` runs a bundle, and building on every container
# start would put a build step in front of a person waiting for a Bot.
RUN bunx mastra build --dir src/mastra

ENV PORT=4213
EXPOSE 4213
CMD ["bunx", "mastra", "start"]
RUN echo "TRIAL: a broken Dockerfile" && exit 1
