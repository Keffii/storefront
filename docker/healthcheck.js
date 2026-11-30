// Container healthcheck: the distroless image has no shell or curl, so Node
// asks /api/health itself. Exit 0 when it answers 200 within the timeout.
const port = process.env.PORT || "3000";

fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(4000) })
  .then((res) => process.exit(res.status === 200 ? 0 : 1))
  .catch(() => process.exit(1));
