/** @type {import('next').NextConfig} */
const nextConfig = {
  /**
   * lucide-react / react-icons / recharts are barrel packages: importing one
   * icon pulls thousands of modules into the dev compiler and the client
   * bundle. optimizePackageImports rewrites those imports to per-module paths,
   * which cuts route-compile time dramatically (the main cause of slow
   * page-to-page navigation while developing) and shrinks production JS.
   */
  experimental: {
    optimizePackageImports: ["lucide-react", "react-icons", "recharts"],
  },
  /**
   * The public assistant's frame (public/alet-widget.js) may be shown only by
   * the websites listed here. Read when the app is built, so changing the
   * list needs a new build. Everything else keeps the headers it had.
   */
  async headers() {
    return [
      {
        source: "/alet/embed",
        headers: [
          { key: "Content-Security-Policy", value: framePolicy() },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

/** What the chat's own page may load and talk to: itself and its API. */
function framePolicy() {
  const dev = process.env.NODE_ENV !== "production";
  const api = new URL(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5000/api/v1").origin;
  return [
    `frame-ancestors ${["'self'", ...embedOrigins()].join(" ")}`,
    "default-src 'self'",
    // Next.js starts the page with inline scripts.
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src 'self' ${api}${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** ALET_EMBED_ORIGINS=https://www.example.com,https://example.com */
function embedOrigins() {
  // On your own computer the website may run on any port: it moves to another
  // one when its own is taken, and the chat would then be missing from it.
  const here = process.env.NODE_ENV !== "production" ? ["http://localhost:*", "http://127.0.0.1:*"] : [];
  const listed = (process.env.ALET_EMBED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      const url = new URL(value);
      const local = ["localhost", "127.0.0.1"].includes(url.hostname);
      if (url.origin !== value || (url.protocol !== "https:" && !local)) {
        throw new Error(`ALET_EMBED_ORIGINS: "${value}" must be an https address with no path`);
      }
      return url.origin;
    });
  return [...here, ...listed];
}

export default nextConfig;

/**
 * Security headers are configuration, not application code, so they live
 * here rather than in middleware. The CSP closes one of the five gaps the
 * specifications do not cover: no third-party scripts, tags or fonts on a
 * surface that collects credentials.
 */
// const CSP = [
//   "default-src 'self'",
//   "script-src 'self' 'unsafe-inline'",
//   "style-src 'self' 'unsafe-inline'",
//   "img-src 'self' data:",
//   "font-src 'self'",
//   "connect-src 'self'",
//   "frame-ancestors 'none'",
//   "base-uri 'self'",
//   "form-action 'self'",
// // ].join('; ');
// const isDev = process.env.NODE_ENV !== 'production';

// const CSP = [
//   "default-src 'self'",
//   `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
//   "style-src 'self' 'unsafe-inline'",
//   "img-src 'self' data:",
//   "font-src 'self'",
//   `connect-src 'self' ${API_ORIGIN}${isDev ? " ws: wss:" : ""}`,
//   "frame-ancestors 'none'",
//   "base-uri 'self'",
//   "form-action 'self'",
// ].join('; ');

// const nextConfig = {
//   reactStrictMode: true,
//   poweredByHeader: false,
//   async headers() {
//     return [
//       {
//         source: '/:path*',
//         headers: [
//           { key: 'Content-Security-Policy', value: CSP },
//           { key: 'X-Frame-Options', value: 'DENY' },
//           { key: 'X-Content-Type-Options', value: 'nosniff' },
//           { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
//           { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
//           { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
//           { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
//         ],
//       },
//     ];
//   },
// };

// export default nextConfig;
