# syntax=docker/dockerfile:1.7
#
# Objekt as a container: the Next.js standalone server on a distroless
# Node.js 22 runtime. Amplify keeps hosting the real site; this image is an
# extra build artifact that also runs on Kubernetes (see deploy/helm).
#
# Without amplify_outputs.json and AWS settings the shop runs in demo mode:
# the catalog comes from the data files, and checkout, accounts and admin say
# they aren't configured. Secrets (Stripe keys, RECEIPT_SECRET, table name)
# are runtime environment variables only, never build arguments or layers.
#
# Base images are pinned by digest; Dependabot ("docker" ecosystem) bumps them.

# ---- Build stage -----------------------------------------------------------
FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS build
WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

# Dependencies first so this layer is cached while only the source changes.
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

COPY . .

# The commit shown by /api/health (next.config.ts reads GITHUB_SHA).
ARG GITHUB_SHA=""
ENV GITHUB_SHA=${GITHUB_SHA} \
    NEXT_OUTPUT=standalone

# prebuild writes an empty amplify_outputs.json stub, so the image has no
# backend addresses baked in.
RUN npm run build && mkdir -p /app/next-cache

# ---- Runtime stage ---------------------------------------------------------
# Distroless: no shell, no package manager, runs as uid 65532 ("nonroot").
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:c73ddeb03e1dc2d579aa111c83d6699c6b8b487e35c0c631d4a3a20229fc25ee AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000

# The app files belong to root and are read-only for the server; only the
# Next.js cache (optimised images) is writable. On Kubernetes the root
# filesystem is read-only and an emptyDir is mounted there instead.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY docker/healthcheck.js ./healthcheck.js
COPY --from=build --chown=65532:65532 /app/next-cache ./.next/cache

USER 65532:65532
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/nodejs/bin/node", "/app/healthcheck.js"]

# The distroless entrypoint is already /nodejs/bin/node.
CMD ["server.js"]
