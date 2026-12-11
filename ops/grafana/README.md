# Grafana Cloud monitoring

The golden-signals dashboard and email alert rules for Objekt, stored as code. Grafana Cloud (free tier) reads the AWS account's CloudWatch metrics through a read-only IAM role.

| File | What it is |
|---|---|
| `dashboard.json` | Dashboard "Objekt: golden signals": latency, traffic, errors and saturation |
| `alert-rules.json` | Nine alert rules in one group, in the body format of Grafana's alerting HTTP API |
| `contact-point.json` | The email contact point the rules notify |
| `apply.mjs` | Creates or updates all of the above through the HTTP API (safe to re-run); `.github/workflows/grafana.yml` runs it |
| `iam/trust-policy.json`, `iam/permissions-policy.json`, `iam/logs-policy.json` | The read-only IAM role Grafana assumes (metrics, and CloudWatch Logs Insights queries) |

No credentials, addresses or account-specific names are stored here. `apply.mjs` fills in `${NAME}` placeholders from environment variables.

## What the dashboard shows

All metrics come from CloudWatch in eu-north-1. `apply.mjs` writes Objekt's Amplify app ID into the panels, and the **DynamoDB table** and **Cart reminder** drop-downs offer only `main` (the default) and `develop`. Other projects in the same AWS account can't be picked, and an old `var-` value in a link is ignored. The names are filled in when the dashboard is applied, not stored in the repo.

| Signal | Panels |
|---|---|
| Latency | Amplify time to first byte (p50/p95/max), DynamoDB `SuccessfulRequestLatency` per operation, cart reminder `Duration` |
| Traffic | Amplify `Requests` and `BytesDownloaded`, DynamoDB consumed read/write units and successful requests per operation, cart reminder `Invocations` |
| Errors | Amplify `4xxErrors`/`5xxErrors` and 5xx rate, the app's own `Objekt/Storefront` metrics `WebhookErrors` and `EmailErrors` (sent by `src/lib/server/monitoring.ts`), Lambda `Errors`, DynamoDB `SystemErrors` and `UserErrors` |
| Saturation | Lambda `ConcurrentExecutions` and `Throttles` (function and region), DynamoDB `ThrottledRequests` and read/write throttle events, Amplify `TokensConsumed` |

Amplify publishes metrics per app, not per branch, so objekt.live (main) and the test site (develop) are combined. Use the `/api/health` uptime check (`.github/workflows/uptime.yml`) to tell them apart.

## Alert rules

All rules are evaluated every 5 minutes, send email through `objekt-email`, and treat "no data" as OK (quiet services publish no data points).

| Rule | Fires when | Severity |
|---|---|---|
| Server errors (5xx) | 5 or more 5xx responses in a 5-minute window | critical |
| Slow responses (p50 with traffic) | median time to first byte over 2 s in a 5-minute window with at least 20 requests, for 15 minutes | warning |
| Very slow responses (p95) | p95 time to first byte over 8 s for 15 minutes | warning |
| Stripe webhook failed | any `WebhookErrors` | critical |
| Order email failed | any `EmailErrors` | warning |
| Cart reminder Lambda errors | any Lambda `Errors` in the last 2 hours | warning |
| Lambda throttled | any Lambda `Throttles` in the last 2 hours | warning |
| DynamoDB read / write throttled | any `ReadThrottleEvents` or `WriteThrottleEvents` on the table (two rules) | warning |

Why no "p95 over 2 s" rule: Amplify's SSR compute takes 4-6 s to start a new instance (a cold start). objekt.live gets little traffic, so in a quiet hour one cold request is the p95, and a p95 rule fires every hour. The p50 rule catches the normal path getting slower; the p95 rule only fires for something far worse than a cold start.

Why the p50 rule needs 20 requests: in a quiet 5-minute window the few requests are mostly cold starts, so even the median is 4-6 s. The old rule (p50 over 1 s) fired and resolved on its own in those windows. Now a window only counts when it has at least 20 requests, where one or two cold starts can't move the median, and the threshold is 2 s, five times the normal warm p50 (under 0.4 s). Quiet windows are skipped; a slowdown with no traffic affects few visitors, and the p95 rule and the uptime check still cover a site that stops answering. The latency rules take the maximum over the last 10 minutes and must hold for 15, so one slow 5-minute window can't fire them.

The CloudWatch alarms in `amplify/backend.ts` (5xx and webhook errors, via SNS) stay in place. Grafana adds the rest and doesn't depend on AWS email delivery.

## Setup

### 1. IAM role for Grafana (once, in AWS)

1. In Grafana Cloud, go to Connections → Data sources → Add → CloudWatch, and choose the authentication provider **Grafana Assume Role**. The instructions box shows Grafana's AWS account ID and your stack's external ID.
2. Fill both into `iam/trust-policy.json` (in a copy, not in Git), then create the role:

   ```sh
   aws iam create-role --profile storefront --role-name grafana-cloud-cloudwatch-read \
     --description "Grafana Cloud: read CloudWatch metrics" \
     --assume-role-policy-document file://trust-policy.filled.json
   aws iam put-role-policy --profile storefront --role-name grafana-cloud-cloudwatch-read \
     --policy-name cloudwatch-read --policy-document file://ops/grafana/iam/permissions-policy.json
   ```

   For CloudWatch Logs (Logs Insights queries in Grafana), add the read-only logs policy too:

   ```sh
   aws iam put-role-policy --profile storefront --role-name grafana-cloud-cloudwatch-read      --policy-name cloudwatch-logs-read --policy-document file://ops/grafana/iam/logs-policy.json
   ```

3. Paste the role ARN into **Assume Role ARN**, set the default region to `eu-north-1`, and click **Save & test**.

The role can only read metrics (`cloudwatch:GetMetricData`, `cloudwatch:ListMetrics`), list regions, and run read-only Logs Insights queries. Logs actions that support resource-level permissions are limited to log groups in eu-north-1; `DescribeLogGroups`, `StopQuery` and `GetQueryResults` need `*`. The external ID condition stops other Grafana customers from assuming it.

### 2. Apply the dashboard and alerts

**Through GitHub Actions (recommended).** `.github/workflows/grafana.yml` runs `apply.mjs` whenever `ops/grafana/` changes on develop, or from the Actions tab. It reads these repository secrets, so nothing is pasted anywhere else and nothing is printed in the log:

| Secret | Value |
|---|---|
| `GRAFANA_URL` | `https://<stack>.grafana.net` |
| `GRAFANA_TOKEN` | Service account token, Editor role (Administration → Users and access → Service accounts) |
| `GRAFANA_DATASOURCE_UID` | The uid at the end of the CloudWatch data source's URL |
| `ALERT_EMAIL` | Where alerts go |

The tables, cart reminder functions and Amplify app ID aren't secrets you set: `apply.mjs` finds them through the CloudWatch data source from the names Amplify gives the main and develop resources, and never prints them. Pull requests that touch these files run `apply.mjs --check`, which uses the same access read-only and writes nothing. Without `GRAFANA_TOKEN` the workflow does nothing.

**From a terminal.**

With the same values as environment variables:

```sh
export GRAFANA_URL=https://<stack>.grafana.net
export GRAFANA_TOKEN=<service account token>
export DATASOURCE_UID=<uid from the CloudWatch data source URL>
export ALERT_EMAIL=<where alerts go>
node ops/grafana/apply.mjs --check     # read-only first
node ops/grafana/apply.mjs
```

`--dry-run` works offline but needs `AMPLIFY_APP_ID`, `TABLE_NAME`, `TABLE_NAME_DEVELOP`, `REMINDER_FUNCTION` and `REMINDER_FUNCTION_DEVELOP` set by hand. Find them with:

```sh
aws amplify list-apps --profile storefront --query "apps[].{name:name,id:appId}"
aws dynamodb list-tables --profile storefront --region eu-north-1
aws lambda list-functions --profile storefront --region eu-north-1 --query "Functions[?contains(FunctionName,'cartReminder')].FunctionName"
```

The rules are sent with `X-Disable-Provenance: true`, so they stay editable in the UI. Change them in this folder and re-run `apply.mjs`, or the next run overwrites edits made in the UI.

### Without the script

- Dashboard: Dashboards → New → Import, upload `dashboard.json`, pick the CloudWatch data source.
- Alerts: the files are API bodies, not UI imports (Grafana Cloud has no file provisioning). Use `apply.mjs`, or `curl -X PUT $GRAFANA_URL/api/v1/provisioning/folder/objekt/rule-groups/objekt-golden-signals` with the filled-in `alert-rules.json`.

## Cost

Grafana Cloud's free tier costs nothing. AWS bills Grafana's `GetMetricData` calls at USD 0.01 per 1,000 metrics (never in the free tier):

- Alert rules: 9 metrics every 5 minutes, about 78,000 a month, roughly USD 0.80.
- Dashboard: about 55 metrics per refresh. Refreshing every 5 minutes while open for 2 hours a day is roughly USD 0.40 a month.

So about USD 1 (roughly 10 kronor) a month. Shorter refresh intervals or a dashboard left open around the clock cost more (about USD 5 a month for 24/7 at 5 minutes).
