import type { TraceMoeResponse } from "@/types";
import { isValidSearchImage, toArrayBuffer } from "@/lib/image-bytes";

const BASE_URL = "https://api.trace.moe";

function getHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (process.env.TRACE_MOE_API_KEY) {
    headers["x-trace-key"] = process.env.TRACE_MOE_API_KEY;
  }
  return headers;
}

/**
 * Send image bytes as multipart/form-data.
 * More reliable than base64 JSON when the MIME type is unknown or large.
 */
export interface SearchOptions {
  timeoutMs?: number;
  /** Restrict the search to one anime (trace.moe `anilistID` filter) — used to verify a candidate. */
  anilistId?: number;
}

export async function searchByBuffer(
  buffer: ArrayBuffer | Buffer | Uint8Array,
  mimeType: string,
  { timeoutMs = 8_000, anilistId }: SearchOptions = {}
): Promise<TraceMoeResponse> {
  const bytes =
    buffer instanceof Buffer || buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);

  if (!isValidSearchImage(bytes)) {
    throw new Error("trace.moe request skipped: invalid or empty image");
  }

  const form = new FormData();
  form.append("image", new Blob([toArrayBuffer(bytes)], { type: mimeType }), "frame.jpg");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const params = new URLSearchParams({ cutBorders: "1" });
    if (anilistId) params.set("anilistID", String(anilistId));
    const response = await fetch(`${BASE_URL}/search?${params}`, {
      method: "POST",
      headers: getHeaders(), // no Content-Type — let fetch set the multipart boundary
      body: form,
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`trace.moe request failed: ${response.status} — ${body}`);
    }
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}
