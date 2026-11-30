export interface TikWMData {
  videoUrl: string;
  /** HD quality URL — different CDN path, often works when `videoUrl` fails. */
  hdVideoUrl: string | null;
  /** Watermarked fallback URL — another CDN path to try if HD also fails. */
  wmVideoUrl: string | null;
  /**
   * TikWM-proxied video URL constructed from the video ID.
   * Unlike the direct TikTok CDN URLs (videoUrl / hdVideoUrl / wmVideoUrl),
   * this goes through tikwm.com's own servers and is NOT IP-restricted to
   * the machine that signed the CDN token.  Try this first.
   */
  tikwmProxyUrl: string;
  coverUrl: string;
  originCoverUrl: string | null;
  /** For photo slideshows: one URL per slide. Null for regular videos. */
  images: string[] | null;
  duration: number;
  title: string;
}

/**
 * Headers for tikwm.com requests. Node's default fetch identifies as "node",
 * which Cloudflare-fronted APIs often refuse (403). Look like the TikWM web page.
 */
export const TIKWM_HEADERS = {
  "Content-Type": "application/x-www-form-urlencoded",
  Accept: "application/json, text/javascript, */*; q=0.01",
  "Accept-Language": "en-US,en;q=0.9",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Origin: "https://www.tikwm.com",
  Referer: "https://www.tikwm.com/",
  "X-Requested-With": "XMLHttpRequest",
};

export async function fetchTikTokVideo(tiktokUrl: string): Promise<TikWMData> {
  const response = await fetch("https://www.tikwm.com/api/", {
    method: "POST",
    headers: TIKWM_HEADERS,
    body: new URLSearchParams({ url: tiktokUrl, hd: "1" }),
  });

  if (!response.ok) {
    throw new Error(`TikWM HTTP ${response.status}`);
  }

  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // e.g. a Cloudflare challenge page instead of JSON when TikWM blocks a server
    throw new Error(`TikWM returned non-JSON (${text.length} chars, starts "${text.slice(0, 40).replace(/s+/g, " ")}")`);
  }

  if (data.code !== 0) {
    throw new Error(`TikWM code ${data.code}: ${String(data.msg ?? "API error").slice(0, 120)}`);
  }

  const slideImages: string[] | null =
    Array.isArray(data.data.images) && data.data.images.length > 0
      ? data.data.images
      : null;

  const videoId: string = data.data.id ?? "";

  return {
    videoUrl: data.data.play,
    hdVideoUrl: data.data.hdplay ?? null,
    wmVideoUrl: data.data.wmplay ?? null,
    // Stable proxy URL through tikwm.com — bypasses TikTok CDN IP restrictions
    tikwmProxyUrl: `https://www.tikwm.com/video/media/play/${videoId}.mp4`,
    coverUrl: data.data.cover,
    originCoverUrl: data.data.origin_cover ?? null,
    images: slideImages,
    duration: data.data.duration || 15,
    title: data.data.title || "",
  };
}
