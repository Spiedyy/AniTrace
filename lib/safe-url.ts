/**
 * Guard for URLs we fetch server-side (or hand to ffmpeg) that come from a
 * third party (TikWM). A compromised or misbehaving upstream must not be able
 * to make us read local files (`file:`, `concat:` …) or hit internal hosts.
 */
const PRIVATE_HOST =
  /^(localhost|.*\.localhost|.*\.internal|.*\.local|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|\[?f[cd][0-9a-f]{2}:.*|\[?fe80:.*)$/i;

export function isSafeRemoteUrl(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== "string" || raw.length > 4096) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  // http is allowed: some TikTok CDN links from TikWM are plain http.
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  const host = url.hostname;
  if (!host || PRIVATE_HOST.test(host)) return false;
  // Bare IPv4 literals are never legitimate TikTok CDN hosts.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  return true;
}
