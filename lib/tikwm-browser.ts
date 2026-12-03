/**
 * Browser-side TikWM lookup. TikWM refuses requests from Render's servers
 * (HTTP 403, Nov 2026) but allows cross-site requests from browsers, and a
 * user's phone has a normal home/mobile IP. The page fetches the post and its
 * comments here and sends them with the search; the server only uses them when
 * its own TikWM request fails, after validating every field.
 */
import type { TikWMRaw } from "@/lib/tikwm";

export interface PrefetchedComment {
  id: string;
  text: string;
  likes: number;
  replyCount: number;
}

/** What the page sends as `prefetched` in the /api/identify body. */
export interface PrefetchedPost extends TikWMRaw {
  comments: PrefetchedComment[];
}

const TIMEOUT_MS = 8_000;

async function postForm(path: string, fields: Record<string, string>, fetchImpl: typeof fetch) {
  const res = await fetchImpl(`https://www.tikwm.com${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const json = await res.json().catch(() => null);
  return json && json.code === 0 ? json.data : null;
}

/** Fetch the post (+ top comments) from the user's browser. Null on any failure. */
export async function prefetchTikTokPost(
  tiktokUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<PrefetchedPost | null> {
  try {
    const postPromise = postForm("/api/", { url: tiktokUrl, hd: "1" }, fetchImpl).catch(() => null);
    // TikWM's free API allows ~1 request/second per IP — counted from when a
    // request starts, so the comments go out while the post (3–5 s) is still
    // loading. Waiting for the post first cost ~2.3 s per search.
    await new Promise((r) => setTimeout(r, 1_100));
    const commentPromise = postForm(
      "/api/comment/list",
      { url: tiktokUrl, count: "50", cursor: "0" },
      fetchImpl
    ).catch(() => null);
    const post = await postPromise;
    if (!post) return null;
    const commentData = await commentPromise;
    const comments: PrefetchedComment[] = Array.isArray(commentData?.comments)
      ? commentData.comments.map((c: { cid?: string; id?: string; text?: string; digg_count?: number; reply_comment_total?: number }) => ({
          id: String(c.cid ?? c.id ?? ""),
          text: String(c.text ?? ""),
          likes: Number(c.digg_count ?? 0),
          replyCount: Number(c.reply_comment_total ?? 0),
        }))
      : [];
    return {
      id: post.id,
      play: post.play,
      hdplay: post.hdplay,
      wmplay: post.wmplay,
      cover: post.cover,
      origin_cover: post.origin_cover,
      images: post.images,
      duration: post.duration,
      title: post.title,
      comments,
    };
  } catch {
    return null;
  }
}
