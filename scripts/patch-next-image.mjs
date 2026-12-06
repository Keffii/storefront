// Backports the Next.js fix "don't share the requester's socket with the
// internal image response" (vercel/next.js#98168, released in 16.x) to the
// Next.js 15 we run. Runs before every build (package.json "prebuild").
//
// The bug: for a local image, /_next/image fetches the source file through an
// in-process mocked request whose mocked response reuses the browser's
// socket. If the browser drops that request before the file is read (a page
// closed or navigated away), `send` sees the dead socket, tears down the file
// stream and never ends the mocked response. The optimizer's response cache
// coalesces every later request for the same image and width onto that one
// fetch, so the image never loads again until the server restarts. In CI this
// left product-page photos pending forever, so page.goto never saw "load".
//
// The patch gives the mocked response no socket, which is what upstream does.
// It does nothing on Next.js 16+ and fails the build if the code it expects
// has changed, so it can't silently stop applying.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const nextDir = dirname(require.resolve("next/package.json"));
const { version } = JSON.parse(readFileSync(join(nextDir, "package.json"), "utf8"));

if (Number(version.split(".")[0]) >= 16) {
  console.log(`[patch-next-image] next@${version} has the upstream fix; nothing to do.`);
  process.exit(0);
}

const MARKER = "/* objekt: no shared socket (vercel/next.js#98168) */";
const CALL = "await handleRequest(mocked.req, mocked.res, ";
const files = ["dist/server/image-optimizer.js", "dist/esm/server/image-optimizer.js"];

for (const rel of files) {
  const file = join(nextDir, rel);
  const source = readFileSync(file, "utf8");
  if (source.includes(MARKER)) continue;
  if (source.split(CALL).length !== 2) {
    console.error(`[patch-next-image] next@${version}: expected one "${CALL}" in ${rel}. Update or remove this patch.`);
    process.exit(1);
  }
  writeFileSync(file, source.replace(CALL, `${MARKER} mocked.res.socket = null;\n        ${CALL}`));
  console.log(`[patch-next-image] patched ${rel} (next@${version}).`);
}
