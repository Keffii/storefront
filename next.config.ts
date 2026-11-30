import { execSync } from "node:child_process";
import type { NextConfig } from "next";

/**
 * Content Security Policy: only the hosts the shop actually uses.
 * - Stripe.js (Klarna messaging) and its iframes; Checkout itself is a redirect.
 * - Cognito for sign-in from the browser.
 * - Google Tag Manager and Analytics only when NEXT_PUBLIC_GTM_ID is set.
 * Next.js inlines its bootstrap scripts and the CSS is inlined at build
 * time, so 'unsafe-inline' stays for scripts and styles; a nonce would force
 * every page to render dynamically and lose the static product pages.
 */
function contentSecurityPolicy(): string {
  const gtm = Boolean(process.env.NEXT_PUBLIC_GTM_ID);
  const dev = process.env.NODE_ENV !== "production";
  const google = gtm ? ["https://www.googletagmanager.com", "https://*.google-analytics.com", "https://*.analytics.google.com"] : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : []), "https://js.stripe.com", ...(gtm ? ["https://www.googletagmanager.com"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https://*.cloudfront.net", "https://*.stripe.com", ...google],
    "font-src": ["'self'", "data:"],
    "connect-src": [
      "'self'",
      "https://cognito-idp.eu-north-1.amazonaws.com",
      "https://cognito-identity.eu-north-1.amazonaws.com",
      "https://api.stripe.com",
      "https://*.stripe.com",
      ...google,
      ...(dev ? ["ws:"] : []),
    ],
    "frame-src": ["https://js.stripe.com", "https://*.stripe.com", "https://*.klarna.com"],
    "form-action": ["'self'", "https://checkout.stripe.com"],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "object-src": ["'none'"],
  };
  return [...Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`), ...(dev ? [] : ["upgrade-insecure-requests"])].join("; ");
}

/**
 * The commit this build came from, shown by /api/health. Amplify sets
 * AWS_COMMIT_ID (sometimes just "HEAD" for webhook builds), CI sets
 * GITHUB_SHA; otherwise ask git. Short SHA only.
 */
function buildCommit(): string {
  const sha = /^[0-9a-f]{40}$/;
  for (const value of [process.env.AWS_COMMIT_ID, process.env.GITHUB_SHA]) {
    if (value && sha.test(value)) return value.slice(0, 7);
  }
  try {
    return execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "unknown";
  }
}

// The container build (Dockerfile) sets NEXT_OUTPUT=standalone to get a
// self-contained server. Amplify and CI builds keep the default output.
const standalone = process.env.NEXT_OUTPUT === "standalone";

const nextConfig: NextConfig = {
  env: { BUILD_COMMIT: buildCommit() },
  ...(standalone ? { output: "standalone" as const } : {}),
  experimental: {
    // The container runs with a read-only root filesystem, so revalidated
    // pages stay in memory instead of being written back into .next/server.
    ...(standalone ? { isrFlushToDisk: false } : {}),
    // Inline the (small) CSS into the HTML: removes render-blocking requests
    // and improves first paint on phones.
    inlineCss: true,
    // Product image uploads from the admin go through server actions.
    serverActions: { bodySizeLimit: "6mb" },
  },
  images: {
    // Product images uploaded in the admin are served from CloudFront.
    remotePatterns: [{ protocol: "https", hostname: "*.cloudfront.net", pathname: "/products/**" }],
  },
  poweredByHeader: false,
  async redirects() {
    // Old category links (?kategori=) moved to /kollektion/<kategori>.
    return [
      {
        source: "/kollektion",
        has: [{ type: "query", key: "kategori", value: "(?<kategori>belysning|vaser|mobler|bordsartiklar)" }],
        destination: "/kollektion/:kategori",
        permanent: true,
      },
      { source: "/kontakt", destination: "/kundservice#kontakt", permanent: true },
      // Favourites were removed; old links go to the collection.
      { source: "/favoriter", destination: "/kollektion", permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self \"https://js.stripe.com\")" },
          { key: "Content-Security-Policy", value: contentSecurityPolicy() },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          // The test site (NOINDEX=true) also says so in a header, which covers
          // files and API responses that have no HTML meta tag.
          ...(process.env.NOINDEX === "true" ? [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] : []),
        ],
      },
      {
        source: "/images/:path*",
        // File names aren't content-hashed, so cache for a day rather than forever.
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
    ];
  },
};

export default nextConfig;
