# Postmortem: <short title>

<!--
Blameless format. Describe what the system and the process allowed to happen, not who made a mistake. People acted on the information they had at the time. If someone "should have known", ask why the system didn't tell them.
Copy this file to docs/postmortems/YYYY-MM-DD-<slug>.md (or docs/drills/ for an exercise) and fill it in within a few days of the incident.
-->

| | |
|---|---|
| **Date** | YYYY-MM-DD |
| **Type** | Incident / Drill (exercise) |
| **Environment** | objekt.live (`main`) / test site (`develop`) |
| **Severity** | SEV1 site down or payments broken / SEV2 a feature broken / SEV3 degraded, no customer impact |
| **Status** | Draft / Reviewed / Action items done |
| **Author** | |
| **Detected by** | Alarm / uptime check / CI / a person |
| **Duration** | From start of impact to resolution, hh:mm |

## Summary

Two or three sentences: what happened, who was affected and how it was fixed.

## Impact

- Who or what was affected (pages, checkout, emails, admin).
- How long, and how many requests, orders or emails, with numbers from logs and metrics where you have them.
- Whether data was lost or needed repair.
- For a drill, say plainly that there was no customer impact.

## Timeline

All times in CET (UTC+1). Note each step: what was seen, decided or done.

| Time | Event |
|---|---|
| hh:mm | The triggering change or event |
| hh:mm | Detected (how) |
| hh:mm | Investigation started; runbook section used |
| hh:mm | Mitigation applied (for example a redeploy of the previous build) |
| hh:mm | Impact ended, verified (how) |
| hh:mm | Durable fix merged (PR link) |

**Time to detect:** … **Time to mitigate:** … **Time to resolve:** …

## Root cause

What actually caused it, and the conditions that let it reach users. Use "5 whys" when it helps. Separate the trigger (the change or event) from the underlying cause (why the system allowed it).

## What went well

- 

## What went badly

- 

## Where we got lucky

- 

## Action items

Each item should prevent this from happening again, detect it sooner, or make recovery faster. Give each one an owner and a tracking link.

| # | Action | Type (prevent / detect / mitigate / process) | Owner | Tracking | Status |
|---|---|---|---|---|---|
| 1 | | | | | Open |

## Runbook changes

Which sections of [runbook.md](runbook.md) were wrong, missing or slow to follow, and what was changed.
