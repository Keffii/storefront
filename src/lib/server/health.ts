import "server-only";
import { isDbConfigured } from "./config";
import { db, GetCommand, table } from "./db";

/**
 * Health check for uptime monitors, container healthchecks and probes.
 * One cheap DynamoDB read of a key that never exists (0.5 read units) with
 * a short timeout. The result never carries table names or error text.
 */
export const DB_TIMEOUT_MS = 1500;

export type DbStatus = "ok" | "unreachable" | "not_configured";

export interface HealthReport {
  status: "ok" | "degraded";
  commit: string;
  timestamp: string;
  checks: { db: DbStatus };
}

export async function checkDatabase(timeoutMs = DB_TIMEOUT_MS): Promise<DbStatus> {
  // Locally, in CI and in the container demo there is no table: the shop
  // runs on its data files, so that is healthy, not an outage.
  if (!isDbConfigured()) return "not_configured";
  try {
    await db().send(
      new GetCommand({ TableName: table(), Key: { pk: "HEALTH", sk: "CHECK" }, ProjectionExpression: "pk" }),
      { abortSignal: AbortSignal.timeout(timeoutMs) },
    );
    return "ok";
  } catch (err) {
    console.warn("[health] db check failed:", (err as Error).name);
    return "unreachable";
  }
}

export async function healthReport(now = new Date()): Promise<HealthReport> {
  const dbStatus = await checkDatabase();
  return {
    status: dbStatus === "unreachable" ? "degraded" : "ok",
    commit: process.env.BUILD_COMMIT || "unknown",
    timestamp: now.toISOString(),
    checks: { db: dbStatus },
  };
}
