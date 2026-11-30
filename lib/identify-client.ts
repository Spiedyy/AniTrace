/**
 * Browser side of /api/identify: asks for the NDJSON stage stream and falls
 * back to plain JSON (cache hits, rate-limit errors and validation errors are
 * always JSON).
 */
import { NDJSON, type IdentifyEvent, type StageEvent } from "@/lib/identify/stages";
import type { IdentifyResponse } from "@/types";

export interface IdentifyCallResult {
  status: number;
  data: IdentifyResponse;
}

export async function identifyWithProgress(
  body: Record<string, unknown>,
  onStage: (e: StageEvent) => void,
  fetchImpl: typeof fetch = fetch
): Promise<IdentifyCallResult> {
  const response = await fetchImpl("/api/identify", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: `${NDJSON}, application/json` },
    body: JSON.stringify(body),
  });

  const type = response.headers.get("content-type") ?? "";
  if (!type.includes(NDJSON) || !response.body) {
    return { status: response.status, data: (await response.json()) as IdentifyResponse };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: IdentifyCallResult | null = null;

  const handleLine = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as IdentifyEvent<IdentifyResponse>;
    if (event.type === "stage") onStage(event);
    else if (event.type === "result") result = { status: event.status, data: event.data };
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: !done });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
    if (done) break;
  }
  handleLine(buffer);

  if (!result) throw new TypeError("identify stream ended without a result");
  return result;
}
