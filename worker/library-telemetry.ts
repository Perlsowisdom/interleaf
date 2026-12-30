/**
 * Privacy-preserving structured observability events for the public Interleaf Library API,
 * zero-auth Public MCP (`/mcp/public`), and `/ql` Workbench.
 *
 * Emits flat JSON objects via `console.log(...)` so Cloudflare Workers Observability
 * indexes every field natively (`cf o11y telemetry query`) with:
 *   - 0 extra bindings (keeps `cloudflare.config.ts` and `adr/0012` self-hosting spotless)
 *   - $0 incremental cost (covered by Workers Paid 20M log events/mo)
 *   - 0 PII (no IP addresses, no auth tokens, no private user `.leaf` note text)
 */

export type LibraryRequestSource = "ql-boot" | "ql-preset" | "ql-custom" | "ql-url" | "ext";

export interface LibApiTelemetryEvent {
  readonly ev: "lib_api";
  readonly route: "query" | "passage" | "lexicon" | "interlinear" | "catalog";
  readonly method: string;
  readonly status: number;
  readonly cache: "hit" | "miss" | "bypass";
  readonly src: LibraryRequestSource;
  readonly origin: string;
  readonly format: "json" | "leaf";
  readonly mode: string;
  readonly target: string;
  readonly strongs: boolean;
  readonly grouped: boolean;
  readonly inline: boolean;
  readonly packCount: number;
  readonly r2Reads: number;
  readonly total: number;
  readonly ms: number;
  readonly q: string;
  readonly err: string;
}

export interface McpPubTelemetryEvent {
  readonly ev: "mcp_pub";
  readonly rpcMethod: string;
  readonly tool: string;
  readonly clientName: string;
  readonly status: number;
  readonly ok: boolean;
  readonly mode: string;
  readonly target: string;
  readonly inline: boolean;
  readonly total: number;
  readonly ms: number;
  readonly q: string;
  readonly err: string;
}

export interface QlUiTelemetryEvent {
  readonly ev: "ql_ui";
  readonly action: string;
  readonly detail: string;
  readonly origin: string;
}

export type LibraryTelemetryEvent = LibApiTelemetryEvent | McpPubTelemetryEvent | QlUiTelemetryEvent;

const ALLOWED_SOURCES = new Set<LibraryRequestSource>([
  "ql-boot",
  "ql-preset",
  "ql-custom",
  "ql-url",
  "ext",
]);

export const ALLOWED_QL_UI_ACTIONS = new Set<string>([
  "copy_mcp_url",
  "copy_agent_snippet",
  "open_agent_drawer",
  "copy_snippet",
  "copy_leaf",
  "copy_json",
  "copy_share_link",
  "tab_leaf",
  "open_overlay",
  "click_wiki_ref",
  "click_chain_open",
]);

let telemetryTestSink: ((event: LibraryTelemetryEvent) => void) | null = null;

export function setLibraryTelemetrySinkForTest(
  sink: ((event: LibraryTelemetryEvent) => void) | null,
): void {
  telemetryTestSink = sink;
}

export function normalizeLibrarySource(request: Request): LibraryRequestSource {
  const raw = (request.headers.get("x-interleaf-source") ?? "").trim().toLowerCase() as LibraryRequestSource;
  return ALLOWED_SOURCES.has(raw) ? raw : "ext";
}

export function normalizeOriginHost(request: Request): string {
  const raw = (request.headers.get("origin") ?? "").trim();
  if (!raw || raw === "null") return "";
  try {
    return new URL(raw).hostname.toLowerCase().slice(0, 80);
  } catch {
    return "";
  }
}

export function sanitizeQueryPreview(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, 160);
}

export function sanitizeUiDetail(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim().toLowerCase();
  return /^[a-z0-9_-]{1,32}$/.test(cleaned) ? cleaned : "";
}

export function classifyClientName(request: Request, explicitName?: string | null): string {
  if (explicitName && explicitName.trim()) {
    return explicitName.replace(/\s+/g, " ").trim().slice(0, 64);
  }
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  if (!ua) return "unknown";
  if (ua.includes("claude")) return "claude";
  if (ua.includes("chatgpt") || ua.includes("openai")) return "chatgpt";
  if (ua.includes("cursor")) return "cursor";
  if (ua.includes("antigravity")) return "antigravity";
  if (ua.includes("curl/")) return "curl";
  if (ua.includes("python") || ua.includes("httpx") || ua.includes("aiohttp")) return "python";
  if (ua.includes("node") || ua.includes("undici") || ua.includes("bun/")) return "node";
  if (ua.includes("go-http-client")) return "go";
  if (ua.includes("mozilla/")) return "browser";
  return "other";
}

export function classifyApiError(status: number, error?: string | null): string {
  if (status >= 200 && status < 300) return "";
  if (status === 429) return "rate_limit";
  if (status === 413) return "oversized_413";
  if (status === 404) return "not_found";
  if (status === 405) return "method_not_allowed";
  if (status >= 500) return "unavailable";
  const msg = (error ?? "").toLowerCase();
  if (status === 422) {
    if (msg.includes("budget") || msg.includes("exceed") || msg.includes("max ")) return "budget_422";
    return "unbounded_422";
  }
  if (msg.includes("query syntax") || msg.includes("e016") || msg.includes("evaluation failed")) return "invalid_ql";
  if (msg.includes("unknown library pack") || msg.includes("unknown category") || msg.includes("too many packs")) {
    return "unknown_pack";
  }
  if (msg.includes("reference") || msg.includes("strong")) return "bad_ref";
  if (msg.includes("json")) return "bad_json";
  return "bad_request";
}

export function emitLibraryTelemetry(event: LibraryTelemetryEvent): void {
  if (telemetryTestSink) {
    telemetryTestSink(event);
    return;
  }
  // Keep local Bun unit-test output clean unless a test sink is explicitly attached.
  if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
    return;
  }
  console.log(event);
}
