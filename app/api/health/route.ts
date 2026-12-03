/**
 * GET /api/health — which build is live (Render sets RENDER_GIT_COMMIT) and
 * since when. Lets us confirm a deploy landed without opening the dashboard.
 * No secrets, no user data. `traceMoeSearchesPerPost` lets the eval estimate
 * what a run will cost on this server.
 */
import { traceMoeSearchesPerPost } from "@/lib/identify/limits";

const startedAt = new Date().toISOString();

export function GET(): Response {
  return Response.json(
    {
      ok: true,
      commit: process.env.RENDER_GIT_COMMIT?.slice(0, 7) || "local",
      startedAt,
      traceMoeSearchesPerPost: traceMoeSearchesPerPost(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
