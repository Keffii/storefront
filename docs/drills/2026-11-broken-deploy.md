# Drill: broken deploy on the test site, rolled back

| | |
|---|---|
| **Date** | 2026-11-30 |
| **Type** | Drill (tabletop exercise). This was not a real incident. |
| **Environment** | Test site (`develop`) only. `main` and objekt.live were not touched. |
| **Severity (simulated)** | SEV2: the test site home page is broken |
| **Status** | Reviewed |
| **Detected by (simulated)** | A person checking the test site after a merge |
| **Duration** | Not measured (see "How the drill was run") |

## How the drill was run

This was a **tabletop exercise**: the scenario was walked through step by step with [the runbook](../runbook.md), against the real CI workflow, `amplify.yml` and backend code. **Nothing was deployed or rolled back in AWS.** On the day, the `storefront` AWS CLI sign-in had expired (`aws sts get-caller-identity --profile storefront` failed with "Please reauthenticate with 'aws login'"). The rollback commands therefore could not run, and nobody signed in on Kevin's behalf. The times below are the expected durations from the workflow settings and earlier runs. They were not measured. Running the same drill live on the test site is action item 1.

## Summary

In the scenario, a pull request that passes CI is squash-merged into `develop`, but it breaks a server component that only fails against the real backend, so the test site home page returns 500. The rollback has two steps: first redeploy the previous good Amplify build of `develop`, then open a revert PR into `develop` so the next deploy doesn't bring the bug back.

## Impact

- None. This was an exercise.
- In the scenario, only the test site is affected. It is `NOINDEX` and used only for checks before a release. objekt.live keeps serving the last release, because `main` only changes through a develop → main PR.

## Timeline (simulated, expected durations)

| T+ | Event |
|---|---|
| 0:00 | The bad PR is squash-merged into `develop`. The `CI` run on the push starts. |
| ~0:07 | The `test` job passes, because the bug needs the real DynamoDB data and CI runs without a backend. `deploy` POSTs to the `AMPLIFY_WEBHOOK_URL_DEVELOP` webhook and logs "Deploy started". The job is green. |
| ~0:13 | The Amplify `develop` build finishes (about 6 minutes) and goes live. The home page returns 500. |
| ~0:15 | Detected by hand while checking the test site. No alarm fires: the `objekt-storefront-5xx` alarm exists only on `main`, and there is no post-deploy check yet. |
| ~0:17 | Runbook → [Rollback](../runbook.md#rollback). The Amplify deployment history shows that the bad commit started the live build, and the previous build is the last good one. |
| ~0:18 | Mitigation: **Redeploy this version** on the previous build. The equivalent CLI command is `aws amplify start-job --job-type RELEASE --commit-id <goodSha>`. |
| ~0:25 | The redeploy goes live. The home page, a product page and the cart work. Impact on the test site ends. |
| ~0:26 | Durable fix: a branch from `develop` with `git revert <sha>`, then a PR into `develop`. |
| ~0:34 | Revert PR CI passes, squash-merged. The deploy runs again from the new `develop` head, which no longer has the bug. |
| ~0:41 | Test site checked again on the revert build. Drill closed. |

**Time to detect:** ~2 min after go-live (by hand, by luck). **Time to mitigate:** ~10 min. **Time to resolve:** ~28 min after go-live.

## Root cause (of the scenario)

- **Trigger:** a code change that works with the seed catalog but fails with the data in DynamoDB.
- **Underlying causes:**
  1. CI runs without an AWS backend. Every AWS-backed feature degrades gracefully there, so some failures only show up after deploy.
  2. The `deploy` job is fire-and-forget. It reports success once the Amplify build has *started* and never checks the site afterwards.
  3. The test site has no alarm and no uptime check, so detection depends on someone looking.

## What went well

- The runbook had a clear two-step rollback: an immediate Amplify redeploy, then a durable revert through `develop`.
- Branch protection on `main` and the develop-first flow kept production out of the blast radius completely.
- A failed Amplify build leaves the previous build live, so a broken *build* never takes the site down. Only a broken *running* build does.
- The webhook handler is idempotent, so replaying Stripe events after a rollback is safe.

## What went badly

- The drill couldn't be run live, because the AWS sign-in had expired. Keeping the sign-in fresh is a precondition for any rollback that uses the CLI.
- A green CI run looked like a successful deploy. Without the Amplify console, nothing showed the site was broken.
- The redeploy is temporary. Anyone who stops after step 1 gets the bug back on the next push to `develop`.
- The Amplify app ID isn't written down anywhere in the repo, so the CLI commands need a lookup first (`aws amplify list-apps`).
- `amplify/backend.ts` points to a README "Deploy" section that doesn't exist.

## Where we got lucky

- In the scenario, detection depended on a person happening to check the test site soon after the merge.

## Action items

| # | Action | Type | Owner | Tracking | Status |
|---|---|---|---|---|---|
| 1 | Run this drill live on the test site once the AWS sign-in is renewed, and record the real timings here | process | Kevin | DevOps item 4 follow-up | Open |
| 2 | Add `/api/health` and a scheduled uptime check of the test site and objekt.live | detect | — | DevOps item 3 | In progress |
| 3 | Add a post-deploy smoke check: wait for the Amplify job, then request `/api/health` and the home page | detect | — | CI follow-up | Open |
| 4 | Consider an alarm on `Objekt/Storefront` / `EmailErrors`, which is sent today but not watched | detect | — | Monitoring (item 3) | Open |
| 5 | Fix the stale "see README, 'Deploy'" comment in `amplify/backend.ts`, or add that section | process | — | — | Open |

## Runbook changes

- Added a warning to [Rollback](../runbook.md#rollback) that an Amplify redeploy is temporary and must be followed by a revert PR.
- Added a note to the system overview that a green `deploy` job only means the Amplify build *started*.
