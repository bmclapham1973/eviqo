# Build stage - always run natively (JS is platform-independent)
# Base image pinned by digest (node:jod-alpine, multi-arch index). Bump the
# digest deliberately to pick up Node and Alpine security updates.
FROM --platform=$BUILDPLATFORM node:jod-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY packages/eviqo-client-api/package*.json ./packages/eviqo-client-api/
COPY packages/eviqo-mqtt/package*.json ./packages/eviqo-mqtt/

# Install ALL dependencies (including dev for TypeScript)
RUN npm ci

# Copy source code
COPY packages/ ./packages/
COPY tsconfig*.json ./

# Build TypeScript
RUN npm run build

# Prune dev dependencies
RUN npm prune --omit=dev

# Runtime stage
FROM node:jod-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498

# Build arguments
ARG BUILD_ARCH=amd64
ARG S6_OVERLAY_VERSION=3.2.0.0
ARG BASHIO_VERSION=0.16.2

# Environment
ENV LANG=C.UTF-8
ENV S6_BEHAVIOUR_IF_STAGE2_FAILS=2
ENV S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0

# Install base packages (bash for bashio, curl and jq for bashio and the
# downloads below, tzdata for local timestamps)
RUN apk add --no-cache \
    bash \
    curl \
    jq \
    tzdata \
    && rm -rf /var/cache/apk/*

# Install s6-overlay (checksums are the release's published .sha256 values;
# update them together with S6_OVERLAY_VERSION)
RUN set -eo pipefail \
    && case "${BUILD_ARCH}" in \
        amd64)   S6_ARCH="x86_64";  S6_SHA="ad982a801bd72757c7b1b53539a146cf715e640b4d8f0a6a671a3d1b560fe1e2" ;; \
        aarch64) S6_ARCH="aarch64"; S6_SHA="868973e98210257bba725ff5b17aa092008c9a8e5174499e38ba611a8fc7e473" ;; \
        armv7)   S6_ARCH="arm";     S6_SHA="9daaa7bc6a776c4e78cd9f2cb1a2f22bf325c8fd230f5ded126a7d89a7d5da5b" ;; \
        armhf)   S6_ARCH="armhf";   S6_SHA="7bf4f2aa29d539f0900943b6ffa092ca82ce57c4386b12be5c21fe9fda6590f5" ;; \
        *)       echo "Unsupported architecture: ${BUILD_ARCH}"; exit 1 ;; \
    esac \
    && S6_URL="https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}" \
    && curl -fsSL -o /tmp/s6-noarch.tar.xz "${S6_URL}/s6-overlay-noarch.tar.xz" \
    && curl -fsSL -o /tmp/s6-arch.tar.xz "${S6_URL}/s6-overlay-${S6_ARCH}.tar.xz" \
    && echo "4b0c0907e6762814c31850e0e6c6762c385571d4656eb8725852b0b1586713b6  /tmp/s6-noarch.tar.xz" | sha256sum -c - \
    && echo "${S6_SHA}  /tmp/s6-arch.tar.xz" | sha256sum -c - \
    && tar -C / -Jxpf /tmp/s6-noarch.tar.xz \
    && tar -C / -Jxpf /tmp/s6-arch.tar.xz \
    && rm -f /tmp/s6-noarch.tar.xz /tmp/s6-arch.tar.xz

# Install bashio (checksum of the v${BASHIO_VERSION} source tarball)
RUN set -eo pipefail \
    && curl -fsSL -o /tmp/bashio.tar.gz "https://github.com/hassio-addons/bashio/archive/v${BASHIO_VERSION}.tar.gz" \
    && echo "d0f0c780c4badd103c00c572b1bf9645520d15a8a8070d6e3d64e35cb9f583aa  /tmp/bashio.tar.gz" | sha256sum -c - \
    && tar -C /tmp -xzf /tmp/bashio.tar.gz \
    && mv "/tmp/bashio-${BASHIO_VERSION}/lib" /usr/lib/bashio \
    && ln -s /usr/lib/bashio/bashio /usr/bin/bashio \
    && rm -rf /tmp/bashio.tar.gz "/tmp/bashio-${BASHIO_VERSION}"

# Set working directory
WORKDIR /app/eviqo-mqtt

# Copy built application from builder (only production deps + compiled JS)
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/package*.json ./

# Copy init scripts
COPY init/services.d/ /etc/services.d/
RUN chmod +x /etc/services.d/*/run /etc/services.d/*/finish

# Labels
LABEL \
    io.hass.name="Eviqo MQTT" \
    io.hass.description="Eviqo EV Charger to MQTT Bridge with Home Assistant Discovery" \
    io.hass.type="addon" \
    io.hass.version="1.0.0" \
    org.opencontainers.image.title="Eviqo MQTT" \
    org.opencontainers.image.description="Bridges Eviqo EV charger data to MQTT with Home Assistant auto-discovery" \
    org.opencontainers.image.source="https://github.com/tsightler/eviqo" \
    org.opencontainers.image.licenses="MIT"

# s6-overlay entrypoint
ENTRYPOINT ["/init"]
