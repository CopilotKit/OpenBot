# LangGraph in TypeScript, as a Bot. Node 22, because LangGraph JS 1.x requires it, running the
# TypeScript sources directly (Node strips the types), so the image holds no build step.
FROM node:22.24.0-bookworm-slim@sha256:33e98153370617144233984251c9a2cb01784ecedc8dad02f5f79c68ad6c247c

WORKDIR /app

# Dependencies before source, so editing the Bot does not re-resolve the framework.
COPY agent-langgraph-ts/package.json agent-langgraph-ts/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY shared/app-note.ts shared/client-executed-tools.ts shared/context-overflow.ts shared/context-room.ts shared/context-summary.ts shared/context-window.ts shared/learned-window.ts shared/listen-port.ts shared/model-call-log.ts shared/model-call-policy.json shared/model-call-policy.ts shared/model-pass.ts shared/model-providers.json shared/model-providers.ts shared/model-retry.json shared/model-retry.ts shared/openai-api.ts shared/output-limit.json shared/output-limit.ts shared/plan-reminder.ts shared/progress-update-rule.json shared/progress-update.ts shared/reasoning-tags.json shared/reasoning-tags.ts shared/recall-earlier-results.ts shared/server-tool-pairs.ts shared/subagent.ts shared/thinking-edit.ts shared/tool-search.ts /shared/
# Which harness profile a built-in Bot runs on (models.ts `runHarnessProfile`): the rule alone, not the profiles.
COPY shared/harness-profile/index.ts shared/harness-profile/gpt-verbosity.ts /shared/harness-profile/
COPY agent-langgraph-ts/src ./src

ENV NODE_ENV=production PORT=4215
EXPOSE 4215
USER node

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4215) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# 0.0.0.0 inside the container (see src/main.ts); Compose decides which host addresses publish it.
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
