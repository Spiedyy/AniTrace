import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Content Security Policy.
 * - 'unsafe-inline' scripts: Next's inline bootstrap + the MAL popup-close page.
 *   Moving to nonces is possible later via proxy.ts but not needed now.
 * - img-src https: result covers come from MAL/AniList CDNs.
 * - When ads are added, extend script-src / frame-src / connect-src for the
 *   ad network and the consent (CMP) script.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  // tikwm.com: the page fetches the TikTok post itself (TikWM blocks Render's IPs).
  `connect-src 'self' https://www.tikwm.com${isDev ? " ws: wss:" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://myanimelist.net",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
  ...(isDev
    ? []
    : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  allowedDevOrigins: ["192.168.178.157"],
  // ffmpeg-static ships a platform binary — it must not be bundled.
  serverExternalPackages: ["ffmpeg-static"],
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
