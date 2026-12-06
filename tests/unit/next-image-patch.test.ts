import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

// scripts/patch-next-image.mjs backports vercel/next.js#98168 (see the script).
// It runs before every build; this checks it still applies to the installed Next.js.
const nextDir = dirname(createRequire(import.meta.url).resolve("next/package.json"));
const major = Number(JSON.parse(readFileSync(join(nextDir, "package.json"), "utf8")).version.split(".")[0]);

describe.runIf(major < 16)("next/image socket patch", () => {
  it("applies, and is idempotent", () => {
    execFileSync(process.execPath, ["scripts/patch-next-image.mjs"]);
    execFileSync(process.execPath, ["scripts/patch-next-image.mjs"]);
    for (const rel of ["dist/server/image-optimizer.js", "dist/esm/server/image-optimizer.js"]) {
      const source = readFileSync(join(nextDir, rel), "utf8");
      expect(source.match(/mocked\.res\.socket = null;/g)).toHaveLength(1);
      expect(source.indexOf("mocked.res.socket = null;")).toBeLessThan(source.indexOf("await handleRequest(mocked.req, mocked.res, "));
    }
  });
});
