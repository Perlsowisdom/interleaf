/**
 * Zero-auth Public Read-Only Streamable HTTP MCP Server (`/mcp/public`).
 *
 * Lets any LLM client (Claude, Cursor, ChatGPT, Antigravity, custom agents) query
 * the 49-pack Open `.leaf` Library, run full Interleaf QL, look up 13,282 Greek/Hebrew
 * Strong's lexicon entries, inspect word-level BSB/KJV interlinear alignments, and
 * validate `.leaf` snippets with ZERO login or API key.
 *
 * Protected by `LIBRARY_POST_RL` (20 req/min/IP) and strict query resource caps.
 */

import {
  executePublicLibraryCatalog,
  executePublicLibraryQuery,
  type LibraryApiEnv,
} from "./library-api";
import { executeInterlinearPassage, executeLexiconLookup } from "./library-lang";
import { parseDocumentWasm, parseRefWasm } from "./wasm";

const PUBLIC_MCP_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

interface JsonRpcReq {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcRes {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const PUBLIC_MCP_INSTRUCTIONS = [
  "Interleaf Public Library MCP (zero-auth, read-only) is SQL for Scripture + 1,800 years of church study: 31,086 BSB/KJV verses with Greek/Hebrew Strong's alignment, 13,282 OpenScriptures lexicon entries, and 49 open-licensed `.leaf` packs (325k notes, 406k xrefs, 8.5k chains).",
  "Prefer `library_query` with Interleaf QL whenever answering research questions:",
  "(1) Original-language verse search: `verses where ref in ROM.8 and strongs = G4151` or `verses where strongs = H2617 and testament = OT limit 50`.",
  "(2) Multi-author passage study: `notes where ref in ROM.8 and text contains \"adoption\" group by by`.",
  "(3) Whole-Bible OT-in-NT quotations/fulfillments: `xrefs where NT -> OT and rel = fulfills limit 50`.",
  "(4) Whole-Bible topical/confessional chains: `chains where links in ISA.53 limit 25`.",
  "(5) Author-wide search: `notes where by = source:augustine* and text contains \"grace\" limit 25`.",
  "(6) Overlay personal `.leaf` notes with historical commentaries via POST `leaf` parameter.",
  "QL syntax hints (avoid E016): Targets are `verses|chapters|marks|xrefs|notes|reads|artifacts|chains|drafts`. Use uppercase 3-letter USFM book codes (`ROM.8`, `PSA.23`, `1CO.15`), `#tag` for tags, `source:<id>` / `human:<id>` / `ai:<model>` for `by`, `strongs = G4151|H2617`, `text contains \"...\"`, `group by book|by|file|rel|tag|kind`, `order by ref|by|date|file`, `limit N`.",
  "For authenticated personal read/write `.leaf` study vaults (OAuth 2.1 + PKCE), connect to `/mcp`.",
].join(" ");

export const PUBLIC_MCP_TOOLS = [
  {
    name: "library_catalog",
    description:
      "List or search all 49 open-licensed `.leaf` packs (Church Fathers, Calvin, Matthew Henry, Aquinas Catena Aurea, Spurgeon, Haydock, Westminster, TSK, etc.) with categories, licenses, and query bounds.",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: ["commentaries", "church-fathers", "creeds", "study-notes", "xrefs"],
          description: "Optional category filter.",
        },
        q: { type: "string", maxLength: 120, description: "Optional search filter on pack ID, title, or author." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "library_passage",
    description:
      "Fetch merged commentaries, Church Fathers, creeds, cross-references, and topical chains for any OSIS (`ROM.8.28`, `PSA.23`) or human (`Romans 8:28-30`) Scripture reference across all 49 packs.",
    inputSchema: {
      type: "object",
      required: ["ref"],
      properties: {
        ref: { type: "string", minLength: 1, maxLength: 80, description: "OSIS or human Scripture reference." },
        target: {
          type: "string",
          enum: ["artifacts", "notes", "xrefs", "chains", "marks", "reads"],
          default: "artifacts",
        },
        packs: { type: "array", items: { type: "string" }, description: "Optional pack ID filter." },
        category: {
          type: "string",
          enum: ["commentaries", "church-fathers", "creeds", "study-notes", "xrefs"],
        },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "library_query",
    description:
      "SQL for Scripture + Personal Study: evaluate full Interleaf Query Language (QL) via single-source Rust WASM over the 31,086-verse BSB/KJV+Strong's corpus, 49 open `.leaf` packs, and optional caller inline `.leaf`. Recipes: (1) `verses where ref in ROM.8 and strongs = G4151`; (2) `verses where strongs = H2617 group by book`; (3) `notes where ref in ROM.8 and text contains \"adoption\" group by by`; (4) `xrefs where NT -> OT and rel = fulfills limit 50`; (5) `chains where links in ISA.53 limit 25`; (6) `notes where by = source:augustine* and text contains \"grace\" limit 25`. Grammar (avoid E016): `<target> [where <expr>] [group by <field>] [order by <field>] [limit <n>]`; targets: `verses|chapters|notes|xrefs|chains|marks|reads|artifacts`; fields: `ref|links|book|testament|section|by|actor|tag|rel|strongs|word|entity|text|text[KJV]|file`.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1, maxLength: 512, description: "Interleaf QL expression." },
        packs: {
          type: "array",
          items: { type: "string" },
          description: "Optional pack IDs (omit for automatic chapter/global/author routing; pass `[]` for inline-only).",
        },
        category: {
          type: "string",
          enum: ["commentaries", "church-fathers", "creeds", "study-notes", "xrefs"],
        },
        leaf: { type: "string", maxLength: 65536, description: "Optional inline `.leaf` snippet merged with results." },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "lexicon_lookup",
    description:
      "Look up a Greek (`G1`–`G5624`) or Hebrew (`H1`–`H8674`) Strong's lexicon entry by code (e.g. `G5485`, `H2617`) or search across all 13,282 OpenScriptures entries by gloss, lemma, or transliteration.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Exact Strong's code (e.g. G5485, H2617)." },
        q: { type: "string", maxLength: 120, description: "Search keyword, lemma, or transliteration (e.g. grace, chesed, pneuma)." },
        lang: { type: "string", enum: ["greek", "hebrew"], description: "Optional language filter." },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "interlinear_passage",
    description:
      "Return CC0 BSB + KJV verse text paired with word-level aligned Greek/Hebrew Strong's tokens (phrase, Strong's code, lemma, transliteration, gloss) for any verse, range, or chapter (up to 176 verses).",
    inputSchema: {
      type: "object",
      required: ["ref"],
      properties: {
        ref: { type: "string", minLength: 1, maxLength: 80, description: "OSIS or human Scripture reference (e.g. ROM.8.28 or 'John 1:1-5')." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "leaf_validate",
    description:
      "Parse and validate any `.leaf` document or snippet via the single-source Rust WASM engine, returning diagnostics (`E001`–`E019`) and artifact counts.",
    inputSchema: {
      type: "object",
      required: ["source"],
      properties: {
        source: { type: "string", minLength: 1, maxLength: 65536, description: "UTF-8 `.leaf` source text." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
] as const;

function publicMcpHeaders(extra: Record<string, string> = {}): Headers {
  return new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
    "Access-Control-Expose-Headers": "Mcp-Protocol-Version",
    "Access-Control-Max-Age": "86400",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    ...extra,
  });
}

function toolOk(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toolErr(message: string) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

async function runPublicTool(
  name: string,
  args: Record<string, unknown>,
  origin: string,
  env: LibraryApiEnv,
): Promise<unknown> {
  if (name === "library_catalog") {
    const out = await executePublicLibraryCatalog(env, {
      origin,
      category: typeof args.category === "string" ? args.category : null,
      q: typeof args.q === "string" ? args.q : null,
    });
    return out.status === 200 ? toolOk(out.body) : toolErr(String(out.body.error ?? "Catalog unavailable."));
  }

  if (name === "library_passage") {
    const rawRef = typeof args.ref === "string" ? args.ref.trim() : "";
    const parsed = parseRefWasm(rawRef);
    if (!parsed || !parsed.canonical) {
      return toolErr(`Unrecognized Scripture reference '${rawRef}'.`);
    }
    const target = typeof args.target === "string" ? args.target.trim().toLowerCase() : "artifacts";
    const limit = typeof args.limit === "number" ? Math.min(500, Math.max(1, Math.trunc(args.limit))) : 50;
    const packs = Array.isArray(args.packs)
      ? args.packs.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => p.trim().toLowerCase())
      : null;
    const category = typeof args.category === "string" ? args.category : null;
    const exec = await executePublicLibraryQuery(env, {
      query: `${target} where ref in ${parsed.canonical} limit ${limit}`,
      packs,
      category,
      limit,
    });
    if (exec.status !== 200 || !exec.result) return toolErr(exec.error ?? "Passage lookup failed.");
    return toolOk({ ...exec.result, query: exec.query, meta: exec.meta } as Record<string, unknown>);
  }

  if (name === "library_query") {
    const query = typeof args.query === "string" ? args.query : "";
    const packs = Array.isArray(args.packs)
      ? args.packs.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => p.trim().toLowerCase())
      : null;
    const explicitEmptyPacks = Array.isArray(args.packs) && args.packs.length === 0;
    const category = typeof args.category === "string" ? args.category : null;
    const inlineLeaf = typeof args.leaf === "string" ? args.leaf : null;
    const limit = typeof args.limit === "number" ? args.limit : 50;
    const exec = await executePublicLibraryQuery(env, {
      query,
      packs,
      explicitEmptyPacks,
      category,
      inlineLeaf,
      limit,
    });
    if (exec.status !== 200 || !exec.result) return toolErr(exec.error ?? "Library query failed.");
    return toolOk({
      ...exec.result,
      query: exec.query,
      ...(exec.result.groupBy ? { groups: exec.groups ?? [] } : {}),
      meta: exec.meta,
    } as Record<string, unknown>);
  }

  if (name === "lexicon_lookup") {
    const out = await executeLexiconLookup(env.LIBRARY_BUCKET, {
      code: typeof args.code === "string" ? args.code : null,
      q: typeof args.q === "string" ? args.q : null,
      lang: typeof args.lang === "string" ? args.lang : null,
      limit: typeof args.limit === "number" ? args.limit : 20,
    });
    return out.status === 200 ? toolOk(out.body) : toolErr(String(out.body.error ?? "Lexicon lookup failed."));
  }

  if (name === "interlinear_passage") {
    const ref = typeof args.ref === "string" ? args.ref : "";
    const out = await executeInterlinearPassage(env.LIBRARY_BUCKET, ref);
    return out.status === 200 ? toolOk(out.body) : toolErr(String(out.body.error ?? "Interlinear lookup failed."));
  }

  if (name === "leaf_validate") {
    const source = typeof args.source === "string" ? args.source : "";
    if (!source.trim()) return toolErr("`source` cannot be empty.");
    if (new TextEncoder().encode(source).length > 65_536) return toolErr("`source` exceeds 64 KB limit.");
    const parsed = parseDocumentWasm(source);
    const errors = parsed.diagnostics.filter((d) => d.severity === "error");
    return toolOk({
      valid: errors.length === 0,
      artifacts: parsed.artifacts.length,
      chains: parsed.chains.length,
      rules: parsed.rules.length,
      diagnostics: parsed.diagnostics,
    });
  }

  return toolErr(`Unknown public MCP tool '${name}'.`);
}

async function handlePublicRpc(
  msg: JsonRpcReq,
  origin: string,
  env: LibraryApiEnv,
): Promise<JsonRpcRes | null> {
  if (msg.id === undefined) return null;
  const id = msg.id ?? null;
  const method = msg.method ?? "";
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;

  if (method === "initialize") {
    const reqVer = typeof params.protocolVersion === "string" ? params.protocolVersion.trim() : "";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: SUPPORTED_VERSIONS.has(reqVer) ? reqVer : PUBLIC_MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: "interleaf-public-library",
          version: "0.1.0",
        },
        instructions: PUBLIC_MCP_INSTRUCTIONS,
      },
    };
  }

  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: PUBLIC_MCP_TOOLS } };
  if (method === "resources/list") return { jsonrpc: "2.0", id, result: { resources: [] } };
  if (method === "prompts/list") return { jsonrpc: "2.0", id, result: { prompts: [] } };

  if (method === "tools/call") {
    const name = typeof params.name === "string" ? params.name : "";
    const toolArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    const result = await runPublicTool(name, toolArgs, origin, env);
    return { jsonrpc: "2.0", id, result };
  }

  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export async function handlePublicMcpRequest(
  request: Request,
  url: URL,
  env: LibraryApiEnv,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: publicMcpHeaders() });
  }
  if (request.method === "DELETE") {
    return new Response(null, { status: 204, headers: publicMcpHeaders() });
  }
  if (request.method !== "POST") {
    return new Response(
      JSON.stringify({
        error: "Use POST /mcp/public for zero-auth Streamable HTTP MCP JSON-RPC 2.0 requests.",
        tools: PUBLIC_MCP_TOOLS.map((t) => t.name),
      }),
      {
        status: 405,
        headers: publicMcpHeaders({
          "Content-Type": "application/json; charset=utf-8",
          Allow: "POST, DELETE, OPTIONS",
        }),
      },
    );
  }

  // Enforce edge rate limit on public MCP calls
  if (env.LIBRARY_POST_RL) {
    const ip =
      request.headers.get("cf-connecting-ip")?.trim() ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "anonymous";
    try {
      const outcome = await env.LIBRARY_POST_RL.limit({ key: `mcp-pub:${ip}` });
      if (!outcome.success) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32029, message: "Rate limit exceeded for /mcp/public (20 req/min/IP)." },
          }),
          {
            status: 429,
            headers: publicMcpHeaders({
              "Content-Type": "application/json; charset=utf-8",
              "Retry-After": "60",
            }),
          },
        );
      }
    } catch {
      // Allow through in local test environments where binding throws
    }
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).length > 98_304) {
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body exceeds 96 KB limit." } }),
      { status: 413, headers: publicMcpHeaders({ "Content-Type": "application/json; charset=utf-8" }) },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } }),
      {
        status: 400,
        headers: publicMcpHeaders({
          "Content-Type": "application/json; charset=utf-8",
          "Mcp-Protocol-Version": PUBLIC_MCP_PROTOCOL_VERSION,
        }),
      },
    );
  }

  if (Array.isArray(body)) {
    if (body.length > 10) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch size exceeds max 10 requests." } }),
        { status: 400, headers: publicMcpHeaders({ "Content-Type": "application/json; charset=utf-8" }) },
      );
    }
    const replies: JsonRpcRes[] = [];
    for (const item of body) {
      if (item && typeof item === "object") {
        const r = await handlePublicRpc(item as JsonRpcReq, url.origin, env);
        if (r) replies.push(r);
      }
    }
    if (replies.length === 0) {
      return new Response(null, { status: 202, headers: publicMcpHeaders({ "Mcp-Protocol-Version": PUBLIC_MCP_PROTOCOL_VERSION }) });
    }
    return new Response(JSON.stringify(replies), {
      status: 200,
      headers: publicMcpHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Mcp-Protocol-Version": PUBLIC_MCP_PROTOCOL_VERSION,
      }),
    });
  }

  if (!body || typeof body !== "object") {
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }),
      { status: 400, headers: publicMcpHeaders({ "Content-Type": "application/json; charset=utf-8" }) },
    );
  }

  const reply = await handlePublicRpc(body as JsonRpcReq, url.origin, env);
  if (!reply) {
    return new Response(null, { status: 202, headers: publicMcpHeaders({ "Mcp-Protocol-Version": PUBLIC_MCP_PROTOCOL_VERSION }) });
  }
  const proto =
    typeof (reply.result as Record<string, unknown> | undefined)?.protocolVersion === "string"
      ? String((reply.result as Record<string, unknown>).protocolVersion)
      : PUBLIC_MCP_PROTOCOL_VERSION;
  return new Response(JSON.stringify(reply), {
    status: 200,
    headers: publicMcpHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Mcp-Protocol-Version": proto,
    }),
  });
}
