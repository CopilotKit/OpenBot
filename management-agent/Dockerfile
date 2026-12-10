# The OpenBot management agent: one small process, run unprivileged. It talks to the Kubernetes API
# with its own in-process client and its ServiceAccount; the image carries no kubectl.
#
# Built from the repository root: docker build --file management-agent/Dockerfile .
#
# The agent is bundled into one file in the first stage, so the image carries no node_modules.
#
# The image also carries the official Helm binary, for one thing only: the agent's own upgrade Job
# (management-agent/src/self-upgrade.ts) runs `helm upgrade` on the agent's release with it, under
# its own ServiceAccount. The agent process never runs it. Pinned to a release and its published
# SHA-256 (https://github.com/helm/helm/releases/tag/v4.3.2), checked by the build.
ARG TARGETARCH=amd64

FROM scratch AS helm-amd64
ADD --checksum=sha256:d1c0278d46beab79582d7e50f5b3dc206944ba8e577cde618513fd07daa53983 \
    https://get.helm.sh/helm-v4.3.2-linux-amd64.tar.gz /helm.tar.gz
FROM scratch AS helm-arm64
ADD --checksum=sha256:df31cb61680ef728f82c770e5280dd565617bee6b039d37e85c677288be4bbb0 \
    https://get.helm.sh/helm-v4.3.2-linux-arm64.tar.gz /helm.tar.gz
FROM helm-${TARGETARCH} AS helm

# oven/bun:1.4.3-slim, pinned.
FROM oven/bun@sha256:14a223fa35747ec728bce300ef85888bc5f7958164d15bbba6a54b22b52a3288 AS build
WORKDIR /src
COPY package.json bun.lock ./
COPY app/package.json app/package.json
COPY shared/package.json shared/package.json
COPY extension/package.json extension/package.json
COPY management-agent/package.json management-agent/package.json
COPY tokens/package.json tokens/package.json
RUN bun install --frozen-lockfile --ignore-scripts --production \
      --filter @openbot/shared --filter @openbot/management-agent
COPY shared/management-contract.ts shared/kubernetes-promotion.ts shared/release-manifest.ts shared/intelligence-manifest.ts shared/
COPY management-agent/src management-agent/src
ARG AGENT_VERSION=0.1.0
RUN bun build management-agent/src/main.ts --target bun \
      --define "process.env.OPENBOT_AGENT_VERSION=\"${AGENT_VERSION}\"" \
      --outfile /out/agent.js
ARG TARGETARCH
COPY --from=helm /helm.tar.gz /tmp/helm.tar.gz
RUN tar -xzf /tmp/helm.tar.gz -C /tmp "linux-${TARGETARCH}/helm" \
    && mv "/tmp/linux-${TARGETARCH}/helm" /out/helm

FROM oven/bun@sha256:14a223fa35747ec728bce300ef85888bc5f7958164d15bbba6a54b22b52a3288
# The repository this image is built from, as every published OpenBot image names it.
LABEL org.opencontainers.image.source="https://github.com/CopilotKit/OpenBot"
COPY --from=build /out/agent.js /app/agent.js
COPY --from=build /out/helm /usr/local/bin/helm
# Not root, and no shell needed at run time. /tmp is the writable volume; with no kubeconfig under
# $HOME the client uses the pod's ServiceAccount.
ENV HOME=/tmp
USER 65532:65532
WORKDIR /tmp
ENTRYPOINT ["bun", "/app/agent.js"]
