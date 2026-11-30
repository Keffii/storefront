#!/usr/bin/env node
/**
 * Applies the Objekt dashboard, email contact point and alert rules to a
 * Grafana Cloud stack through its HTTP API. Safe to re-run: everything is
 * created or overwritten by a fixed uid. See README.md in this folder.
 *
 *   node ops/grafana/apply.mjs            apply
 *   node ops/grafana/apply.mjs --dry-run  print what would be sent
 *
 * Configuration comes only from environment variables, so nothing secret
 * or account-specific is stored in the repository.
 */
import { readFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const dryRun = process.argv.includes("--dry-run");

const REQUIRED = ["GRAFANA_URL", "GRAFANA_TOKEN", "DATASOURCE_UID", "AMPLIFY_APP_ID", "TABLE_NAME", "REMINDER_FUNCTION", "ALERT_EMAIL"];
const missing = REQUIRED.filter((name) => !process.env[name] && !(dryRun && name === "GRAFANA_TOKEN"));
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(", ")}`);
  process.exit(1);
}

const FOLDER = { uid: "objekt", title: "Objekt" };
const base = process.env.GRAFANA_URL.replace(/\/$/, "");

/** Reads a JSON file from this folder, filling in ${NAME} from the environment. */
function load(file) {
  const text = readFileSync(new URL(file, here), "utf8").replace(/\$\{([A-Z_]+)\}/g, (match, name) =>
    REQUIRED.includes(name) ? JSON.stringify(process.env[name]).slice(1, -1) : match,
  );
  return JSON.parse(text);
}

async function api(method, path, body, { allow404 = false } = {}) {
  if (dryRun) {
    console.log(`\n${method} ${path}\n${body ? JSON.stringify(body, null, 2) : ""}`);
    return null;
  }
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GRAFANA_TOKEN}`,
      "Content-Type": "application/json",
      // Keep the rules editable in the Grafana UI after an API import.
      "X-Disable-Provenance": "true",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (allow404 && res.status === 404) return null;
  if (!res.ok) throw new Error(`${method} ${path} failed: HTTP ${res.status} ${await res.text()}`);
  return res.status === 204 ? {} : res.json();
}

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
