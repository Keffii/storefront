# Objekt operations runbook

What to do when something breaks. Each scenario lists symptoms, how to confirm, the fix and how to verify it. After any incident that customers could have noticed, write a postmortem with [the template](postmortem-template.md). [drills/](drills/) has the practice runs.

## How the system fits together

| Part | Where | Notes |
|---|---|---|
| Production | https://objekt.live, branch `main` | Changes arrive only through develop → main pull requests, merged by Kevin with a merge commit. `main` is protected: a PR is required, the `test` check must pass, and admins are included. |
| Test site | Amplify branch `develop` | Feature branches are squash-merged here first. The site is `NOINDEX=true`. |
| CI | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | The `test` job runs lint, type-check, Vitest, the build, Playwright e2e, visual regression and Lighthouse budgets. When it fails, it uploads a `reports` artifact (kept 7 days). |
| Deploy | `deploy` job in `ci.yml` | Runs only on a push or manual run on `main`/`develop`, after `test` passes. It POSTs to an Amplify incoming webhook: secret `AMPLIFY_WEBHOOK_URL` for main, `AMPLIFY_WEBHOOK_URL_DEVELOP` for develop. GitHub environment `production` or `staging`. Concurrency `deploy-<branch>`, never cancelled. **It does not wait for Amplify or check the site afterwards. A green deploy job only means the build was started.** |
| Amplify build | [`amplify.yml`](../amplify.yml) | The backend step runs `npx ampx pipeline-deploy` (Cognito, the DynamoDB table, IAM, S3/CloudFront, the cart-reminder Lambda, alarms). The frontend step copies selected env vars into `.env.production`, then runs `npm run build`. It takes about 6 minutes. A failed build leaves the previous build live. |
| Data | One DynamoDB table (`StorefrontTable` in [`amplify/backend.ts`](../amplify/backend.ts)) | On-demand billing, TTL attribute `ttl`, GSIs `gsi1` and `gsi2`. The generated table name is `custom.tableName` in `amplify_outputs.json`. Each Amplify branch has its own table. |
| Payments | Stripe Checkout, **test keys only** ([`src/lib/server/stripe.ts`](../src/lib/server/stripe.ts) refuses live keys) | The webhook is `POST /api/stripe/webhook`, verified with `STRIPE_WEBHOOK_SECRET`. |
| Email | SES v2 in eu-north-1, sender `EMAIL_FROM` | The account is in the SES sandbox, so mail only reaches verified addresses. Sending never throws and never breaks an order. |
| Region | eu-north-1 (Stockholm) | |

**Alarms** exist only on the `main` backend (`AWS_BRANCH === "main"`). They notify the SNS topic `StorefrontAlerts`, which sends email to `ALERT_EMAIL`:

- `objekt-storefront-webhook-errors`: `Objekt/Storefront` / `WebhookErrors` ≥ 1 in 5 minutes.
- `objekt-storefront-5xx`: `AWS/AmplifyHosting` / `5xxErrors` ≥ 5 in 5 minutes.

The app also sends a custom metric, `Objekt/Storefront` / `EmailErrors`, but no CloudWatch alarm watches it.

**Grafana alerts.** Grafana Cloud reads the same CloudWatch metrics and emails `ALERT_EMAIL` through the `objekt-email` contact point. Its nine rules (5xx, latency, webhook and email errors, Lambda errors and throttles, DynamoDB throttles) and the golden-signals dashboard are code in [`ops/grafana/`](../ops/grafana/README.md), applied by the Grafana workflow when that folder changes on develop. Change rules there, not in the Grafana UI. Amplify metrics have no branch dimension, so they cover objekt.live and the test site together.

**Logs.** Server logs from the Next.js SSR compute are in the Amplify console under the app's **Hosting → Monitoring → Hosting compute logs**, which opens CloudWatch Logs. The cart reminder logs to `/aws/lambda/<generated cart-reminder name>`. Log lines have bracket prefixes: `[webhook]`, `[checkout]`, `[email]`, `[monitoring]`, `[catalog]`, `[events]` and `cart-reminder:`.

**Ground rules during an incident**

- Never push to `main` and never merge into `main` without Kevin. Every fix goes PR → `develop` → test site → release PR → `main`.
- The fastest way to stop the damage is to redeploy the previous good Amplify build ([Rollback](#rollback)). The durable fix is a revert or fix in Git.
- Stripe runs in test mode, so no real money moves. Treat it like production anyway.
- AWS CLI commands below use `--profile storefront --region eu-north-1`. If they fail with a login error, see [Expired AWS sign-in](#expired-aws-sign-in).

---

## Rollback

**Symptoms.** A deploy went out and the site is broken or wrong. You might see 5xx errors, a broken page, a failing uptime check or the `objekt-storefront-5xx` alarm.

**Confirm.**

1. In the Amplify console, open the app, then the branch (`main` or `develop`), and check the deployment history: which build is live and when it started.
2. Match the build's commit to GitHub: `gh run list --branch main --limit 5` (or `--branch develop`).
3. Check that the problem started with that deploy and isn't an outside dependency (Stripe, SES, AWS). See [Stripe](#stripe-down-or-webhooks-failing) and [SES](#ses-email-failing).

**Fix: step 1, stop the damage by redeploying the previous build (minutes).**

1. In the Amplify console, open the branch's deployment history, pick the last good build and choose **Redeploy this version**.
2. Or use the CLI. List the jobs and find the last good commit:

   ```powershell
   aws amplify list-jobs --app-id <appId> --branch-name develop --max-items 10 --profile storefront --region eu-north-1
   ```

   Then build that commit again:

   ```powershell
   aws amplify start-job --app-id <appId> --branch-name develop --job-type RELEASE --commit-id <goodSha> --profile storefront --region eu-north-1
   ```

   (`aws amplify list-apps` shows the app ID.)
3. Know the limits:
   - **The redeploy is temporary.** The next push to that branch deploys the branch head again, including the bad commit.
   - The build runs the backend step too, so the backend (CDK) goes back to that commit as well. Data in DynamoDB is untouched. Removing a resource can delete it, though: the table and the image bucket have `RemovalPolicy.DESTROY`. Before redeploying, check that the old commit still defines the same resources.

**Fix: step 2, make it durable with a revert PR.**

1. Branch from `develop`, then revert the bad change. For a squash-merge commit:

   ```powershell
   git revert <sha>
   ```

   For a merge commit:

   ```powershell
   git revert -m 1 <sha>
   ```
2. Open a PR into `develop`, wait for CI to pass, squash-merge it and check the test site.
3. If production is affected, open a develop → main PR. Kevin merges it with a merge commit.
4. Never revert straight on `main`. Branch protection blocks it anyway.

**Verify.**

- The Amplify branch shows the good build (or the revert commit) as deployed.
- The site works: the home page, a product page and the cart.
- The uptime check is green, and the 5xx alarm is back to OK (main).
- `git log origin/develop` (and `origin/main`) contains the revert, so the next deploy won't bring the problem back.

---

## Failed deploy

**Symptoms.** The site didn't change after a merge, or a deploy job or Amplify build is red.

**Confirm which half failed.**

1. **The GitHub `deploy` job is red.** The webhook POST failed:

   ```powershell
   gh run view <runId> --log-failed
   ```

   Usual causes:
   - The `AMPLIFY_WEBHOOK_URL` / `AMPLIFY_WEBHOOK_URL_DEVELOP` secret is missing, or the webhook was deleted or recreated in Amplify.
   - Amplify's API is having problems (check the AWS Health Dashboard).
   - The 5-minute timeout was hit.
2. **The deploy job is green but the site didn't change.** The Amplify build failed. Open the failed job in the Amplify console and check which phase failed:
   - **Backend** (`ampx pipeline-deploy`): a CloudFormation/CDK error, such as a resource conflict, a missing permission or a service quota. The CloudFormation console shows the failing stack event.
   - **Frontend build**: `npm ci` or `npm run build` failed. Usual causes are a missing env var (for example `RECEIPT_SECRET` shorter than 32 characters makes the production build throw) or a dependency problem.
3. Either way, **the previous build stays live**, so customers see the old version and nothing is down.

**Fix.**

- Webhook secret: in Amplify, open **Hosting → Build settings → Incoming webhooks** and copy the URL or create a new one. Then run:

  ```powershell
  gh secret set AMPLIFY_WEBHOOK_URL_DEVELOP --repo Keffii/storefront
  ```

  (For `main`, set `AMPLIFY_WEBHOOK_URL` instead. Both secrets sit in the `production`/`staging` environments or at repo level, wherever they are now.) Then run the deploy again:

  ```powershell
  gh run rerun <runId> --failed
  ```
- Amplify build failure caused by code: fix it in a PR into `develop`, like any other change.
- Amplify build failure caused by env vars: go to **Hosting → Environment variables**, fix the value for that branch, then use **Redeploy this version** on the latest build. `amplify.yml` only copies the variables in its `grep` list into `.env.production`. A new server-side variable has to be added to that list.
- Temporary AWS problem: when the AWS Health Dashboard is clear again, choose **Redeploy this version** in Amplify, or rerun the deploy job.

**Verify.**

- The Amplify job for the commit is green and marked deployed.
- The site shows the change. Look at a page or feature that the commit changed.

---

## CI red on main

**Symptoms.** The `CI` run on a `main` push is red. The `deploy` job then never runs, so objekt.live stays on the previous release. It isn't down, but the release didn't ship.

**Confirm.**

1. Find the failing run and step:

   ```powershell
   gh run list --branch main --limit 5
   ```

   ```powershell
   gh run view <runId> --log-failed
   ```
2. Download the `reports` artifact (Playwright report, visual diffs, Lighthouse results):

   ```powershell
   gh run download <runId> -n reports
   ```
3. Classify it:
   - **Flaky.** Playwright already retries once in CI, and a Lighthouse score can sit just under the budget. Run it again:

     ```powershell
     gh run rerun <runId> --failed
     ```

     If it passes on the rerun, it was flaky. Note it, and open an issue if it keeps happening.
   - **Real failure.** The same step fails every time and shows up on `develop` too. Reproduce it locally with `npm ci`, then `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` and `npm run test:e2e`. On Kevin's machine, run Lighthouse only in CI, never locally.
   - **Visual diffs.** The `*-diff.png` files show the change. If it's intended, refresh the baselines on a branch, never on main:

     ```powershell
     gh workflow run visual-baselines.yml --ref <branch>
     ```

**Fix.**

1. Never push a fix to `main`. Branch from `develop`, fix, open a PR into `develop`, wait for CI to pass and squash-merge.
2. Open a develop → main PR. Kevin merges it.
3. If main is red because a release PR broke it, reverting through develop is fine too (see [Rollback](#rollback), step 2).

**Verify.** The next `main` run is green, the `deploy` job ran, and the Amplify `main` build deployed (see [Failed deploy](#failed-deploy)).

---

## Stripe down or webhooks failing

**Symptoms.**

- Checkout returns an error: `POST /api/checkout` gives a **502** (`[checkout] Stripe error` in the logs). A **503** means `STRIPE_SECRET_KEY` isn't set for that branch.
- Payments succeed and the customer sees the `/tack` page, but **no order appears in the admin panel** and no confirmation email arrives. The `/tack` page reads the session straight from Stripe, so it can look fine even when the webhook failed.
- The `objekt-storefront-webhook-errors` alarm fires (main only).

**Confirm.**

1. Check https://status.stripe.com for an incident.
2. In the Stripe Dashboard (test mode), go to **Developers → Webhooks**, open the endpoint for that site and look at the failed deliveries and their response codes.

| Response | Meaning | Usual cause |
|---|---|---|
| 400 `Invalid signature` | Signature check failed | The `STRIPE_WEBHOOK_SECRET` in Amplify doesn't match the endpoint's signing secret. The endpoint was recreated, or test and live secrets are mixed up. |
| 400 `Missing signature` | No `stripe-signature` header | The request didn't come from Stripe, or a proxy stripped the header |
| 503 | Not configured | `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` is missing, or DynamoDB isn't configured (`[webhook] DynamoDB not configured`) |
| 500 | Handler error | `[webhook] failed to handle <type> <id> ...` in the logs. Often DynamoDB (see [throttling](#dynamodb-throttling)) or a bug. |

3. Check the logs for `[webhook]` lines (see [Logs](#how-the-system-fits-together)).

**Fix.**

- **Stripe outage.** Nothing to fix on our side. Checkout fails cleanly with a 502 and Stripe retries webhooks it couldn't deliver. Wait it out, then check that the failed deliveries went through.
- **Wrong or rotated secret.**
  1. Copy the signing secret from the Stripe endpoint.
  2. In Amplify, go to **Hosting → Environment variables** and set `STRIPE_WEBHOOK_SECRET` for that branch.
  3. Redeploy. The value is copied into `.env.production` at build time, so it takes effect only after a new build.
- **Handler error.** Fix the cause (code via PR → develop, or DynamoDB).
- **Replay the missed events.** After the fix, resend each failed event from the Dashboard (**Resend** on the delivery), or use the Stripe CLI:

  ```powershell
  stripe events resend <evt_id>
  ```

  Replaying is safe:
  - The order ID is the Checkout session ID, and `createOrder` is conditional on `attribute_not_exists(pk)`. A duplicate does nothing, so stock, gift cards and emails are never doubled.
  - Status changes are conditional on the previous status.

  Stripe also retries failed deliveries on its own for a while, but don't count on it in test mode.

**Verify.**

- New deliveries return 200 in the Stripe Dashboard.
- The orders show up in the admin panel with the right status.
- `objekt-storefront-webhook-errors` is back to OK.
- A test purchase with card `4242 4242 4242 4242` creates an order and sends a confirmation to a verified address.

---

## SES email failing

**Symptoms.**

- No order, shipping or return emails. Orders are still created, because sending never breaks an order.
- Logs show `[email] send failed: <name> <message>`.
- The `Objekt/Storefront` / `EmailErrors` metric is above zero. It has no alarm, so check it by hand.
- The cart reminder logs `cart-reminder: send failed <name>`, or `cart-reminder: not configured, skipping`.
- The contact form returns 503 when neither `CONTACT_TO` nor `EMAIL_FROM` is set.

**Confirm.**

1. Find the error name in the logs, then look it up below.

| Error | Meaning |
|---|---|
| `MessageRejected` "Email address is not verified" | **The account is in the SES sandbox.** The recipient (or sender) isn't a verified identity. This is expected for unverified customer addresses. |
| `AccessDeniedException` | The SSR compute role or the Lambda lost `ses:SendEmail`. Check `amplify/backend.ts`. |
| `AccountSendingPausedException`, `SendingPausedException` | SES paused sending, usually because of a high bounce or complaint rate |
| `TooManyRequestsException`, `LimitExceededException` | The sending rate or the daily quota was exceeded |

2. Check the account status:

   ```powershell
   aws sesv2 get-account --profile storefront --region eu-north-1
   ```

   It shows whether sending is enabled, the sandbox status and the quota. Also check the identity behind `EMAIL_FROM`:

   ```powershell
   aws sesv2 get-email-identity --email-identity <domain-or-address> --profile storefront --region eu-north-1
   ```

   The identity must be verified, and DKIM must be successful.
3. Check https://health.aws.amazon.com for SES problems in eu-north-1.

**Fix.**

- Missing config: set `EMAIL_FROM` (and `CONTACT_TO` if you need it) in the Amplify environment variables, then redeploy. The cart-reminder Lambda bakes `EMAIL_FROM`, `SITE_URL` and `RECEIPT_SECRET` in at deploy time, so it needs a redeploy too.
- Identity problem: verify the identity again or fix the DNS records in the SES console.
- Sending paused: read the reason in the SES console (**Account dashboard → Reputation**), fix the source of bounces or complaints, then ask AWS to resume. **This changes account settings. Kevin does it.**
- Sandbox: leaving the sandbox needs a production-access request to AWS. **This is Kevin's decision.** In the demo, being in the sandbox is intentional.
- Mail that failed is **not resent automatically**. The cart reminder marks a cart as reminded before sending, so a failed reminder is skipped for good. Order emails can be triggered again from the admin panel where an action sends one (shipped, cancelled, refund). Otherwise, let it go. It's a demo.

**Verify.**

- Send yourself a test: use the contact form, or make a test purchase to a verified address.
- No new `[email] send failed` lines in the logs.
- `EmailErrors` stays at zero.

---

## DynamoDB throttling

The table uses **on-demand** billing, so throttling is rare. It can still happen when:

- traffic jumps far above the previous peak, or
- one partition key gets hot. Candidates in this schema:
  - `gsi1pk = "CARTS"`: every saved cart shares one GSI partition.
  - `RATE#<scope>#<key>` counters during abuse.

**Symptoms.**

- Logs show `ProvisionedThroughputExceededException` or `ThrottlingException`.
- `[webhook] failed to handle ...` errors (the webhook returns 500 and Stripe retries).
- Checkout errors.
- `[catalog] read failed` (the catalog then falls back to the seed products in `src/data/products.ts`, so pages still render).
- The SDK retries throttled calls a few times with backoff before it gives up. There is no custom retry config.

**Confirm.**

1. In CloudWatch, go to **Metrics → DynamoDB → Table metrics** for the table, and also the GSI metrics. Look at `ThrottledRequests`, `ReadThrottleEvents`/`WriteThrottleEvents`, and `ConsumedRead`/`WriteCapacityUnits` around the time of the errors.
2. If the throttles are on `gsi1` while the table itself is fine, the `CARTS` partition is the likely cause.
3. Check whether the traffic is real or abuse. A spike in `RATE#` writes points to a bot. The rate limits use the client IP from `CloudFront-Viewer-Address`.

**Fix.**

- **Short spike.** On-demand capacity adapts within minutes, and the SDK retries plus Stripe's webhook retries ride it out. Watch the metrics, then replay any webhooks that failed (see [Stripe](#stripe-down-or-webhooks-failing)).
- **Abuse.** The app already rate-limits per IP. For a sustained attack, putting a WAF rate rule in front of Amplify is the next step. **It costs money, so ask Kevin first.**
- **Hot key.** Fixing it needs a code change: shard the key (for example `CARTS#<n>`), or reduce how often it is written. Do it as a normal PR into develop.
- **Finding the hot key.** CloudWatch Contributor Insights shows the hot keys, but it costs extra. Ask Kevin before turning it on, and turn it off afterwards.

**Verify.**

- The throttle metrics are back to zero.
- No new throttling errors in the logs.
- Any webhooks that failed have been replayed and return 200.

---

## Expired AWS sign-in

**Symptoms.** Any AWS CLI command on Kevin's machine fails with something like:

```text
aws: [ERROR]: Error loading login session token: Unable to load a existing login session ... Please reauthenticate with 'aws login'.
```

Local dev against the real backend logs `[catalog] read failed: CredentialsProviderError` and falls back to the seed catalog. **The deployed sites are not affected.** They use the Amplify compute role, not this sign-in.

**Confirm.**

```powershell
aws sts get-caller-identity --profile storefront
```

It fails while the session is expired.

**Fix.** Only Kevin runs this, because it opens a browser sign-in:

```powershell
aws login --profile storefront
```

An agent never signs in, never changes credentials and never creates access keys.

**Verify.** `aws sts get-caller-identity --profile storefront` prints the account and ARN, and `npm run dev` loads the catalog from DynamoDB without `[catalog] read failed`.

---

## Site down (uptime check)

[`.github/workflows/uptime.yml`](../.github/workflows/uptime.yml) checks `/` and `/api/health` on objekt.live and the test site every 15 minutes (three tries each). Scheduled workflows only run from `main`. On failure it opens an issue titled "Site down: uptime check failing" with the label `uptime`, or comments on the open one. When every check answers 200 again, it closes the issue.

`/api/health` returns `{"status","commit","timestamp","checks":{"db"}}`: 200 with `db: "ok"` when healthy, 503 with `status: "degraded"` and `db: "unreachable"` when DynamoDB doesn't answer within 1.5 s. `commit` shows which build is live.

**Symptoms.**

- The uptime workflow fails, and an issue is opened or commented on.
- The site doesn't load, or `/api/health` returns an error.
- The `objekt-storefront-5xx` alarm fires (main).

**Confirm.**

1. Check from outside:

   ```powershell
   curl.exe -sS -o NUL -w "%{http_code} %{time_total}s`n" https://objekt.live/
   ```

   Do the same for `https://objekt.live/api/health` and the test site.
2. See whether a deploy just happened (Amplify deployment history, `gh run list --branch main`). If so, go to [Rollback](#rollback).
3. Look at the health response. If it reports the database as unreachable, see [DynamoDB](#dynamodb-throttling) and the IAM role. If the page loads but checkout fails, see [Stripe](#stripe-down-or-webhooks-failing).
4. Check the AWS Health Dashboard for Amplify Hosting, CloudFront or DynamoDB problems in eu-north-1.
5. A DNS or certificate error on objekt.live points to the domain setup: Amplify **Hosting → Custom domains**, or the registrar.

**Fix.**

- Caused by a deploy: [Rollback](#rollback).
- AWS incident: wait it out. Post a note on the uptime issue with the AWS Health link.
- Domain or certificate: fix it in Amplify's custom-domain settings. **This changes account settings, so check with Kevin.**

**Verify.**

- The site loads and `/api/health` reports OK.
- The next scheduled uptime run passes. Close the issue with a short note.
- If customers could have noticed, write a [postmortem](postmortem-template.md).

---

## Slow responses (latency alerts)

**Symptoms.** The Grafana alert "Slow responses (p50 over 2 s with traffic)" or "Very slow responses (p95 over 8 s)" fires, or pages feel slow.

**Know what's normal.** Warm requests answer in 0.2-0.6 s. A request that lands on a new SSR compute instance (a cold start) takes 4-6 s. On objekt.live that happens after a few quiet minutes, or when a burst (often a vulnerability scanner) needs more instances. Occasional 5 s requests are expected and don't fire the alerts. The p50 alert ignores 5-minute windows with fewer than 20 requests, because cold starts make up most of those.

**Confirm.**

1. Open the Grafana dashboard "Objekt: golden signals". Compare Amplify p50 and p95 with traffic, and look at DynamoDB latency and throttles.
2. Time a few requests to the same page. Only the first slow and the rest fast means cold starts:

   ```powershell
   1..3 | % { curl.exe -s -o NUL -w "%{time_starttransfer}s`n" https://objekt.live/ }
   ```

3. See whether a deploy just happened (`/api/health` shows the live commit).
4. Amplify access logs show time to first byte per path (Amplify console → Hosting → Monitoring → Access logs).

**Fix.**

- After a deploy: [Rollback](#rollback), then find the slow code in the diff.
- Slow DynamoDB calls or throttling: [DynamoDB throttling](#dynamodb-throttling).
- Many slow requests from one scanner IP: nothing to do unless it lasts. A WAF costs money, so check with Kevin.

**Verify.** p50 is back under 0.4 s on the dashboard and the alert resolves (Grafana emails when it does).
