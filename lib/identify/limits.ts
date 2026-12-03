/**
 * trace.moe searches per request (verification + open search, or one per slide).
 * The paid key has a 1,000/24 h quota shared by the live app and the eval — keep
 * this low. TRACE_MOE_MAX_SEARCHES overrides; ANITRACE_CONSTRAINED=1 mimics Render
 * locally. /api/health reports it so the eval can estimate a run's cost.
 */
export function traceMoeSearchesPerPost(env: NodeJS.ProcessEnv = process.env): number {
  return (
    Number(env.TRACE_MOE_MAX_SEARCHES) ||
    (env.VERCEL ? 8 : env.RENDER || env.ANITRACE_CONSTRAINED ? 12 : 36)
  );
}
