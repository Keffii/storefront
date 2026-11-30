import { NextResponse } from "next/server";
import { healthReport } from "@/lib/server/health";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * GET /api/health: 200 when the shop can serve, 503 when the database is
 * unreachable. Public and cheap; never cached by a CDN or the browser.
 */
export async function GET() {
  const report = await healthReport();
  return NextResponse.json(report, {
    status: report.status === "ok" ? 200 : 503,
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}
