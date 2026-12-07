import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn();
let configured = true;

vi.mock("@/lib/server/config", () => ({ isDbConfigured: () => configured }));
vi.mock("@/lib/server/db", () => ({
  db: () => ({ send }),
  table: () => "storefront-secret-table-name",
  GetCommand: class {
    constructor(public input: unknown) {}
  },
}));

beforeEach(() => {
  configured = true;
  send.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("BUILD_COMMIT", "abc1234");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("/api/health", () => {
  it("returns 200, the commit and a timestamp when the database answers", async () => {
    send.mockResolvedValue({});
    const { GET } = await import("@/app/api/health/route");
    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(body).toMatchObject({ status: "ok", commit: "abc1234", checks: { db: "ok" } });
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  it("answers HEAD with the same status code and no body", async () => {
    const { HEAD } = await import("@/app/api/health/route");

    send.mockResolvedValue({});
    const ok = await HEAD();
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("");

    send.mockRejectedValue(Object.assign(new Error("boom"), { name: "TimeoutError" }));
    const down = await HEAD();
    expect(down.status).toBe(503);
    expect(down.headers.get("cache-control")).toContain("no-store");
    expect(await down.text()).toBe("");
  });

  it("reads with a timeout so a hung database can't hang the check", async () => {
    send.mockResolvedValue({});
    const { checkDatabase } = await import("@/lib/server/health");
    await checkDatabase();
    const options = send.mock.calls[0][1] as { abortSignal: AbortSignal };
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it("returns 503 without leaking the error or table name when the database fails", async () => {
    send.mockRejectedValue(Object.assign(new Error("User arn:aws:iam::123:role/x is not authorized on storefront-secret-table-name"), { name: "AccessDeniedException" }));
    const { GET } = await import("@/app/api/health/route");
    const res = await GET();
    const text = await res.text();

    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toMatchObject({ status: "degraded", checks: { db: "unreachable" } });
    expect(text).not.toMatch(/arn:|storefront-secret-table-name|AccessDenied/);
  });

  it("treats a timeout as unreachable", async () => {
    send.mockImplementation((_cmd, { abortSignal }: { abortSignal: AbortSignal }) =>
      new Promise((_, reject) => abortSignal.addEventListener("abort", () => reject(abortSignal.reason))),
    );
    const { checkDatabase } = await import("@/lib/server/health");
    await expect(checkDatabase(20)).resolves.toBe("unreachable");
  });

  it("is healthy without a database (local, CI and container demo mode)", async () => {
    configured = false;
    const { GET } = await import("@/app/api/health/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", checks: { db: "not_configured" } });
    expect(send).not.toHaveBeenCalled();
  });
});
