FROM mcr.microsoft.com/playwright:v1.66.0-noble@sha256:34fd38488e4367bb217f88795119f8f07eb2822ee8684d7f24d3430945319bbe

COPY --chmod=0755 bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx && install -d -o 1001 -g 1001 /work

USER 1001:1001
ENV HOME=/home/pwuser CI=true
WORKDIR /work
COPY --chown=1001:1001 deps/ ./
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 bun --no-env-file install --frozen-lockfile --ignore-scripts \
    && cd desktop \
    && bun --no-env-file install --frozen-lockfile --ignore-scripts

COPY --chown=1001:1001 source/ ./
RUN --network=none bun --no-env-file scripts/generate-app-config.ts
