#!/usr/bin/env node
/**
 * Applies the Objekt dashboard, email contact point and alert rules to a
 * Grafana Cloud stack through its HTTP API. Safe to re-run: everything is
 * created or overwritten by a fixed uid. See README.md in this folder.
 *
 *   node ops/grafana/apply.mjs            apply
 *   node ops/grafana/apply.mjs --check    read-only: verify access and inputs, write nothing
 *   node ops/grafana/apply.mjs --dry-run  offline: print what would be sent
 *
 * Configuration comes only from environment variables, so nothing secret
 * or account-specific is stored in the repository. The production table,
 * cart reminder function and Amplify app ID are found through the CloudWatch
 * data source when TABLE_NAME, REMINDER_FUNCTION or AMPLIFY_APP_ID are unset.
 * Resource names are never printed.
 */
import { readFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const dryRun = process.argv.includes("--dry-run");
const check = process.argv.includes("--check");
const REGION = "eu-north-1";

const env = { ...process.env };
const ALWAYS = dryRun ? ["DATASOURCE_UID", "ALERT_EMAIL"] : ["GRAFANA_URL", "GRAFANA_TOKEN", "DATASOURCE_UID", "ALERT_EMAIL"];
const DISCOVERABLE = ["AMPLIFY_APP_ID", "TABLE_NAME", "REMINDER_FUNCTION"];
const PLACEHOLDERS = ["DATASOURCE_UID", "ALERT_EMAIL", ...DISCOVERABLE];

const missing = ALWAYS.filter((name) => !env[name]).concat(dryRun ? DISCOVERABLE.filter((name) => !env[name]) : []);
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(", ")}`);
  process.exit(1);
}

const FOLDER = { uid: "objekt", title: "Objekt" };
const base = (env.GRAFANA_URL ?? "").replace(/\/$/, "");

async function api(method, path, body, { allow404 = false } = {}) {
  const write = method !== "GET";
  if (dryRun || (check && write)) {
    if (dryRun) console.log(`\n${method} ${path}\n${body ? JSON.stringify(body, null, 2) : ""}`);
    return null;
  }
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.GRAFANA_TOKEN}`,
      "Content-Type": "application/json",
      // Keep the rules editable in the Grafana UI after an API import.
      "X-Disable-Provenance": "true",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (allow404 && res.status === 404) return null;
  // Grafana's error bodies can echo request details, so only the status is shown.
  if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} failed: HTTP ${res.status}`);
  return res.status === 204 ? {} : res.json();
}

/** CloudWatch dimension values through the data source (ListMetrics: metrics with data in the last two weeks). */
async function dimensionValues(namespace, metricName, dimensionKey) {
  const params = new URLSearchParams({ region: REGION, namespace, metricName, dimensionKey, dimensionFilters: "{}" });
  const rows = await api("GET", `/api/datasources/uid/${env.DATASOURCE_UID}/resources/dimension-values?${params}`);
  return (rows ?? []).map((r) => (typeof r.value === "object" ? r.value?.value : (r.value ?? r.text))).filter(Boolean);
}

/** Fills in the production table, cart reminder and Amplify app from the names Amplify gives them. */
async function discover() {
  if (DISCOVERABLE.every((name) => env[name])) return;
  const tables = (await dimensionValues("AWS/DynamoDB", "ConsumedReadCapacityUnits", "TableName")).filter((t) =>
    /^amplify-[a-z0-9]+-main-branch-.*StorefrontTable/.test(t),
  );
  if (!env.TABLE_NAME) {
    if (tables.length !== 1) throw new Error(`Expected one main-branch storefront table in CloudWatch, found ${tables.length}`);
    env.TABLE_NAME = tables[0];
  }
  env.AMPLIFY_APP_ID ??= env.TABLE_NAME.match(/^amplify-([a-z0-9]+)-/)?.[1];
  if (!env.AMPLIFY_APP_ID) throw new Error("Could not work out the Amplify app ID");
  if (!env.REMINDER_FUNCTION) {
    // Amplify shortens the branch name in function names ("main" becomes "mai").
    const prefix = new RegExp(`^amplify-${env.AMPLIFY_APP_ID}-mai.*cartreminder`, "i");
    const fns = (await dimensionValues("AWS/Lambda", "Invocations", "FunctionName")).filter((f) => prefix.test(f));
    if (fns.length !== 1) throw new Error(`Expected one main-branch cart reminder in CloudWatch, found ${fns.length}`);
    env.REMINDER_FUNCTION = fns[0];
  }
  console.log("found: production table, cart reminder function and Amplify app");
}

/** Reads a JSON file from this folder, filling in ${NAME} placeholders. */
function load(file) {
  const text = readFileSync(new URL(file, here), "utf8").replace(/\$\{([A-Z_]+)\}/g, (match, name) =>
    PLACEHOLDERS.includes(name) ? JSON.stringify(env[name]).slice(1, -1) : match,
  );
  return JSON.parse(text);
}

// Also proves the token works and the data source can read CloudWatch.
if (!dryRun) await discover();

// 1. Folder
if (dryRun || !(await api("GET", `/api/folders/${FOLDER.uid}`, null, { allow404: true }))) {
  await api("POST", "/api/folders", FOLDER);
}
console.log(`folder: ${FOLDER.title}`);

// 2. Dashboard (its CloudWatch data source and dimensions are template variables)
const dashboard = load("dashboard.json");
await api("POST", "/api/dashboards/db", { dashboard: { ...dashboard, id: null }, folderUid: FOLDER.uid, overwrite: true, message: "ops/grafana/apply.mjs" });
console.log(`dashboard: ${dashboard.title}`);

// 3. Email contact point
const contact = load("contact-point.json");
const existing = dryRun ? [] : await api("GET", `/api/v1/provisioning/contact-points?name=${encodeURIComponent(contact.name)}`);
if (existing.some((c) => c.uid === contact.uid)) await api("PUT", `/api/v1/provisioning/contact-points/${contact.uid}`, contact);
else await api("POST", "/api/v1/provisioning/contact-points", contact);
console.log(`contact point: ${contact.name}`);

// 4. Alert rules (one group, replaced as a whole)
const group = load("alert-rules.json");
await api("PUT", `/api/v1/provisioning/folder/${FOLDER.uid}/rule-groups/${encodeURIComponent(group.title)}`, group);
console.log(`alert rules: ${group.rules.length} in ${group.title}`);
if (check) console.log("check only: nothing was written");
