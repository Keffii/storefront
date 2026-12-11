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
 * or account-specific is stored in the repository. The tables, cart
 * reminder functions and Amplify app ID are found through the CloudWatch
 * data source when TABLE_NAME(_DEVELOP), REMINDER_FUNCTION(_DEVELOP) or
 * AMPLIFY_APP_ID are unset.
 * Resource names are never printed.
 */
import { readFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const dryRun = process.argv.includes("--dry-run");
const check = process.argv.includes("--check");
const REGION = "eu-north-1";

const env = { ...process.env };
const ALWAYS = dryRun ? ["DATASOURCE_UID", "ALERT_EMAIL"] : ["GRAFANA_URL", "GRAFANA_TOKEN", "DATASOURCE_UID", "ALERT_EMAIL"];
const DISCOVERABLE = ["AMPLIFY_APP_ID", "TABLE_NAME", "TABLE_NAME_DEVELOP", "REMINDER_FUNCTION", "REMINDER_FUNCTION_DEVELOP"];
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
  // Grafana Cloud and its CloudWatch data source sometimes answer 5xx or drop
  // the connection for a moment, so try up to 3 times with a short backoff.
  // Reads and PUTs by a fixed uid are safe to repeat. The two create POSTs
  // (folder, contact point) can get a 409 on a retry if the lost first attempt
  // did create; the next run then finds the resource and updates it.
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${env.GRAFANA_TOKEN}`,
          "Content-Type": "application/json",
          // Keep the rules editable in the Grafana UI after an API import.
          "X-Disable-Provenance": "true",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status < 500 || attempt === 3) break;
      console.log(`${method} ${path.split("?")[0]}: HTTP ${res.status}, retrying`);
    } catch (err) {
      if (attempt === 3) throw new Error(`${method} ${path.split("?")[0]} failed: ${err.message}`);
      console.log(`${method} ${path.split("?")[0]}: network error, retrying`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** (attempt - 1)));
  }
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

/** Exactly one name in `names` must match, or the setup has changed and nothing is applied. */
function only(names, pattern, what) {
  const hits = names.filter((n) => pattern.test(n));
  if (hits.length !== 1) throw new Error(`Expected one ${what} in CloudWatch, found ${hits.length}`);
  return hits[0];
}

/**
 * Fills in Objekt's Amplify app ID and its tables and cart reminders on main
 * and develop, from the names Amplify gives them. The dashboard gets these as
 * fixed values, so it can never show another project in the same account.
 */
async function discover() {
  if (DISCOVERABLE.every((name) => env[name])) return;
  const tables = await dimensionValues("AWS/DynamoDB", "ConsumedReadCapacityUnits", "TableName");
  env.TABLE_NAME ??= only(tables, /^amplify-[a-z0-9]+-main-branch-.*StorefrontTable/, "main-branch storefront table");
  env.AMPLIFY_APP_ID ??= env.TABLE_NAME.match(/^amplify-([a-z0-9]+)-/)?.[1];
  if (!env.AMPLIFY_APP_ID) throw new Error("Could not work out the Amplify app ID");
  const app = env.AMPLIFY_APP_ID;
  env.TABLE_NAME_DEVELOP ??= only(tables, new RegExp(`^amplify-${app}-develop-branch-.*StorefrontTable`), "develop storefront table");
  // Amplify shortens branch names in function names ("main" becomes "mai", "develop" "dev").
  const fns = await dimensionValues("AWS/Lambda", "Invocations", "FunctionName");
  env.REMINDER_FUNCTION ??= only(fns, new RegExp(`^amplify-${app}-mai.*cartreminder`, "i"), "main-branch cart reminder");
  env.REMINDER_FUNCTION_DEVELOP ??= only(fns, new RegExp(`^amplify-${app}-dev.*cartreminder`, "i"), "develop cart reminder");
  console.log("found: Amplify app, and the storefront table and cart reminder on main and develop");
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
