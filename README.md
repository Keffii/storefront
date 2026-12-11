# Objekt: portfolio storefront

[![CI](https://github.com/Keffii/storefront/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Keffii/storefront/actions/workflows/ci.yml?query=branch%3Amain)
[![Release](https://img.shields.io/github/v/release/Keffii/storefront)](https://github.com/Keffii/storefront/releases/latest)
[![Uptime](https://github.com/Keffii/storefront/actions/workflows/uptime.yml/badge.svg)](https://github.com/Keffii/storefront/actions/workflows/uptime.yml)

**Live:** https://objekt.live

A complete Swedish web shop for a made-up homeware brand, built as a portfolio project. It works like a real shop, except that payments run in Stripe's test mode and the products don't exist.

To try checkout, pay with the test card `4242 4242 4242 4242`, any future date and any CVC. Order emails only reach verified addresses, because the shop's email sending is in test mode.

![Browsing to a product, picking a colour and adding it to the cart](docs/screenshots/demo.gif)

## What it does

- 34 products with colour and size variants, instant search, and filters kept in the URL
- Stripe Checkout with card and Klarna, plus discount codes and gift cards
- Order tracking, self-service returns and refunds, and an email for every step
- Customer accounts with order history, data export and account deletion
- An admin panel for live stock, orders, refunds and review moderation
- A cookie banner with equal accept and decline buttons, so analytics only run after consent

![The shop on a phone: home, product and category pages](docs/screenshots/phone.webp)

## Built with

Next.js 15 (App Router, TypeScript) on AWS Amplify Gen 2, with DynamoDB, Cognito, S3 and CloudFront, SES for email and CloudWatch alarms. Payments go through Stripe Checkout and signed webhooks.

Around it: GitHub Actions, Docker, Helm, kind, Trivy, cosign, GitHub Container Registry, Grafana Cloud and Dependabot.

```mermaid
flowchart LR
  browser[Browser] --> cdn[Amplify hosting / CloudFront]
  cdn --> app[Next.js server rendering]
  app --> ddb[(DynamoDB)]
  app --> cognito[Cognito]
  app --> s3[S3]
  app --> ses[SES email]
  app -->|Checkout| stripe[Stripe]
  stripe -->|signed webhooks| app
  app -. metrics .-> cw[CloudWatch]
  cw -->|read-only IAM role| grafana[Grafana Cloud]
```

## Pipeline

![CI/CD pipeline: pull request and Dependabot updates run CI and container checks, merge to develop deploys the test site, a protected main deploys objekt.live, with uptime checks, CloudWatch and Grafana alerts as code. Five AI agents: code review and CI triage on pull requests, an upgrade fixer for major Dependabot updates, release notes on the release PR, and incident triage for Grafana alerts](docs/screenshots/pipeline.webp)

Every pull request runs [CI](.github/workflows/ci.yml): a Trivy scan of the production dependencies (fails on fixable high or critical issues), lint, type-check, Vitest unit tests, a production build, Playwright end-to-end and visual tests, Lighthouse budgets, and GitHub's dependency review. Each run also saves a CycloneDX SBOM.

- Every action is pinned to a commit SHA, and each workflow and job only gets the permissions it needs (read-only unless it says otherwise).
- Dependabot opens weekly updates for npm packages, the pinned actions and the Dockerfile's base images.
- Branches: feature branches merge into `develop`, which deploys to a test site. Releases merge `develop` into `main`, which deploys to objekt.live. `main` is protected: changes need a pull request and a passing `test` check. Deploys only start when that check passes.
- A release gets a tag and a GitHub Release, and [release-sbom.yml](.github/workflows/release-sbom.yml) attaches a CycloneDX SBOM of the production dependencies to it.

### AI agents

Claude agents comment on pull requests and incident issues. Apart from the upgrade fixer, which can push a fix to a Dependabot branch, they only comment. None of them can approve, merge or deploy, and the `test` check, the protected `main` branch and a person merging still decide what ships.

- **AI review** ([ai-review.yml](.github/workflows/ai-review.yml)) reviews each pull request against the project's rules in [.github/ai-review.md](.github/ai-review.md) (server-side prices, verified and idempotent Stripe webhooks, stock that can't go below zero, no secrets, accessibility, tests for new behaviour) and leaves inline comments and a summary. It can read the code and the diff but can't run commands.
- **AI CI triage** ([ai-ci-triage.yml](.github/workflows/ai-ci-triage.yml)) runs when CI fails on a pull request. It reads the failed logs and the diff as text, never checks out or runs the pull request's code, and keeps one comment up to date with the likely cause, a classification (real bug, flaky test, infrastructure, dependency) and a suggested fix.
- **AI incident triage** ([ai-incident-triage.yml](.github/workflows/ai-incident-triage.yml)) runs when an outage or alert issue opens: the uptime check's "Site down" issue, a "Grafana alert" issue, or an issue someone labels `incident`. It reads the issue, the live `/api/health` answers, the latest commits and the recent deploy runs, and comments once with the likely cause, what to check in the runbook and whether to roll back. It can't reach AWS and never deploys or rolls back.
- **AI upgrade fixer** ([ai-upgrade-fixer.yml](.github/workflows/ai-upgrade-fixer.yml)) runs when CI fails on a Dependabot pull request that raises one npm package by a major version. Claude updates the code for the new version, and the workflow runs lint, type-check, unit tests and the build again. If they pass, it pushes the fix to the Dependabot branch and restarts CI; if not, it comments with what breaks. One attempt per Dependabot commit, never changes workflows, never merges.
- **AI release notes** ([ai-release-notes.yml](.github/workflows/ai-release-notes.yml)) runs on release pull requests (develop into main). It drafts the release notes from the commits and merged pull requests, in the style of the previous GitHub Release, suggests the next version number, and keeps one comment up to date on each push. It doesn't edit the pull request, tag or publish.

The review and CI triage agents skip drafts, forks and Dependabot. All agents run on Claude Sonnet with a turn limit and a timeout, and do nothing until the `ANTHROPIC_API_KEY` repository secret is set. To turn them off, delete that secret or disable the workflows in the Actions tab.

## Container and Kubernetes

Amplify hosts the shop. The same app also builds as a container image, as an extra artifact that runs on a laptop or any Kubernetes cluster.

- The [Dockerfile](Dockerfile) is a multi-stage build on a distroless Node.js 22 image, pinned by digest. It runs as a non-root user, keeps the app files read-only and has a healthcheck on `/api/health`. No secrets go into the image.
- [container.yml](.github/workflows/container.yml) builds the image on every pull request, scans it with Trivy, writes a CycloneDX SBOM and smoke-tests it. Pushes to `develop` and `main` publish it to `ghcr.io/keffii/storefront`, sign it keyless with cosign through GitHub OIDC, and attach the SBOM as a signed attestation.

```sh
docker run --rm -p 3000:3000 --read-only --tmpfs /app/.next/cache \
  -e RECEIPT_SECRET="$(openssl rand -hex 24)" ghcr.io/keffii/storefront:main

cosign verify ghcr.io/keffii/storefront:main \
  --certificate-identity-regexp '^https://github.com/Keffii/storefront/\.github/workflows/container\.yml@refs/heads/(main|develop)$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Without backend settings the image runs in demo mode: the catalog comes from the data files, and checkout, accounts and admin say they aren't configured.

The Helm chart in [deploy/helm/objekt](deploy/helm/objekt) sets resource requests and limits, a readiness probe on `/api/health` with liveness and startup probes on the port, a read-only root filesystem, a NetworkPolicy and an optional Ingress. In CI it is linted, installed on a kind cluster and smoke-tested. [deploy/README.md](deploy/README.md) shows how to run both locally.

## Monitoring

- [`/api/health`](https://objekt.live/api/health) returns the deployed commit and a database check (one cheap DynamoDB read with a short timeout). It answers 200 when the shop can serve and 503 when the database is unreachable.
- [uptime.yml](.github/workflows/uptime.yml) runs every 15 minutes from `main`, checks the home page and `/api/health` on objekt.live and the test site, opens an issue when a check fails and closes it on recovery. It also reads which Objekt alert rules are firing in Grafana and keeps one "Grafana alert" issue open while any of them fire. Each new issue gets an AI incident triage comment.
- Grafana Cloud reads CloudWatch by assuming a read-only IAM role, so Grafana stores no AWS keys. The golden-signals dashboard (latency, traffic, errors, saturation), the alert rules and the email contact point are code in [ops/grafana](ops/grafana), applied by [grafana.yml](.github/workflows/grafana.yml). The latency alerts fire on p50 over 2 s in 5-minute windows with at least 20 requests, and on p95 over 8 s, so cold starts in quiet hours don't trigger them. [ops/grafana/README.md](ops/grafana/README.md) lists every panel and rule.

<table>
  <tr>
    <td width="50%" align="center">
      <a href="docs/screenshots/grafana-overview-latency.webp"><img src="docs/screenshots/grafana-overview-latency.webp" width="100%" alt="Grafana overview and latency: requests, 5xx errors, p95 latency, webhook and email errors, Amplify time to first byte, DynamoDB latency and Lambda duration"></a><br>
      <sub>Overview + latency</sub>
    </td>
    <td width="50%" align="center">
      <a href="docs/screenshots/grafana-traffic.webp"><img src="docs/screenshots/grafana-traffic.webp" width="100%" alt="Grafana traffic: requests, DynamoDB consumed capacity, bytes downloaded, cart reminder invocations and DynamoDB requests by operation"></a><br>
      <sub>Traffic</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="docs/screenshots/grafana-errors.webp"><img src="docs/screenshots/grafana-errors.webp" width="100%" alt="Grafana errors: HTTP 4xx and 5xx, server error rate, app errors, cart reminder errors and DynamoDB errors"></a><br>
      <sub>Errors</sub>
    </td>
    <td width="50%" align="center">
      <a href="docs/screenshots/grafana-saturation.webp"><img src="docs/screenshots/grafana-saturation.webp" width="100%" alt="Grafana saturation: Lambda concurrency and throttles, DynamoDB throttles and Amplify request tokens"></a><br>
      <sub>Saturation</sub>
    </td>
  </tr>
</table>

## Operations

The [runbook](docs/runbook.md) covers rollback, failed deploys and outages. There is a [postmortem template](docs/postmortem-template.md) and a written [broken-deploy drill](docs/drills/2026-11-broken-deploy.md).

## Run locally

Uses Node 22, the version CI runs.

```bash
cp .env.example .env.local
npm ci
npm run dev
```

All environment variables are optional. Without Stripe keys and an Amplify backend the shop still runs; checkout, accounts, reviews and the admin panel say they aren't configured.
