/**
 * Single-source-of-truth OpenAPI 3.1.0 specification builder for Interleaf's
 * public client API (`/v1/leaf`), Streamable HTTP MCP server (`/mcp`),
 * Personal Access Tokens (`/api/me/grants`), and OAuth 2.1 discovery
 * (RFC 8414, RFC 9728, stateless RFC 7591).
 *
 * Imported by:
 *   - `worker/openapi.ts` (serves live origin-bound `GET /openapi.json` & `/docs/openapi.json`)
 *   - `scripts/sync-agentic.mjs` (emits static `public/openapi.json` for build & discovery checks)
 */

import {
  API_VERSION,
  LIBRARY_API_LIMITS,
  LIBRARY_CATEGORIES,
  LIBRARY_CORS,
  LIBRARY_PASSAGE_TARGETS,
  PRIVATE_MCP_TOOL_NAMES,
  PUBLIC_MCP_TOOL_NAMES,
} from "./library-contract.mjs";

const LIB_JSON_ERROR = (description) => ({
  description,
  headers: {
    "Access-Control-Allow-Origin": { $ref: "#/components/headers/CorsAllowOrigin" },
  },
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/LibraryErrorResponse" } },
  },
});

const LIB_RATE_LIMITED = (description) => ({
  description,
  headers: {
    "Access-Control-Allow-Origin": { $ref: "#/components/headers/CorsAllowOrigin" },
    "Retry-After": { $ref: "#/components/headers/RetryAfter" },
    "X-RateLimit-Limit": { $ref: "#/components/headers/RateLimitLimit" },
  },
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/LibraryErrorResponse" } },
  },
});

const LIB_CORS_OK_HEADERS = {
  "Access-Control-Allow-Origin": { $ref: "#/components/headers/CorsAllowOrigin" },
  "X-RateLimit-Limit": { $ref: "#/components/headers/RateLimitLimit" },
};

export function buildOpenApiSpec(origin = "https://account.route.bible") {
  const cleanOrigin = String(origin).replace(/\/$/, "");
  const privateToolsList = PRIVATE_MCP_TOOL_NAMES.map((t) => `\`${t}\``).join(", ");
  const publicToolsList = PUBLIC_MCP_TOOL_NAMES.map((t) => `\`${t}\``).join(", ");
  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://spec.openapis.org/oas/3.1/dialect/base",
    info: {
      title: "Interleaf Public API",
      version: API_VERSION,
      summary:
        "HTTP, WebSocket, and MCP API for the public Open .leaf Library & Interleaf QL (`/v1/library/*`, `/mcp/public`) and personal `.leaf` study files (`/v1/leaf`, `/mcp`).",
      description:
        `Interleaf exposes two complementary API surfaces backed by the same single-source Rust WASM engine: (1) Public, keyless, browser-CORS-enabled (\`Access-Control-Allow-Origin: ${LIBRARY_CORS.allowOrigin}\`, \`Access-Control-Allow-Headers: ${LIBRARY_CORS.allowHeaders}\`) Open .leaf Library & Interleaf QL endpoints (\`/v1/library/*\`, \`/mcp/public\`) serving 49 open-licensed study packs, 31,086 BSB/KJV+Strong's verses, and 13,282 Greek/Hebrew lexicon entries; and (2) Authenticated single-resource personal study sync (\`/v1/leaf\`, \`/mcp\`) with content negotiation (\`text/plain\`, \`application/json\`, \`text/markdown\`), \`ETag\`/\`If-None-Match\` (\`304\`), union merges (\`PATCH\`), optimistic 3-way merges (\`PUT\` + \`If-Match\`), Hibernatable WebSocket pokes (\`interleaf-poke-v1\`), and strict human/AI provenance (\`leaf:propose\`).`,
      license: {
        name: "MIT",
        url: "https://github.com/dpshde/interleaf/blob/main/LICENSE",
      },
      contact: {
        name: "DPS Labs",
        url: "https://interleaf.bible/contact",
      },
    },
    servers: [
      { url: cleanOrigin, description: "Active Interleaf API origin" },
      ...(cleanOrigin !== "https://interleaf.bible"
        ? [{ url: "https://interleaf.bible", description: "Production Interleaf origin" }]
        : []),
      ...(cleanOrigin !== "https://account.route.bible"
        ? [{ url: "https://account.route.bible", description: "Production route.bible / Interleaf account API" }]
        : []),
    ],
    tags: [
      { name: "Leaf", description: "Canonical personal .leaf study file (`/v1/leaf`)" },
      {
        name: "Library",
        description: `Public Open .leaf Library & Full Interleaf QL API (\`/v1/library/*\`, zero auth, CORS \`${LIBRARY_CORS.allowOrigin}\`, edge-cached, rate-limited \`${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min\` GET / \`${LIBRARY_API_LIMITS.postRateLimitPerMinute}/min\` POST)`,
      },
      { name: "MCP", description: "Streamable HTTP Model Context Protocol servers (`/mcp/public` zero-auth read-only and `/mcp` OAuth 2.1 personal vault)" },
      { name: "Auth", description: "OAuth 2.1 + PKCE, stateless DCR, and Personal Access Tokens" },
    ],
    security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
    paths: {
      "/v1/library/catalog": {
        get: {
          tags: ["Library"],
          operationId: "getLibraryCatalog",
          summary: "List all 49 Open .leaf Library packs, categories, licenses, and QL guardrails",
          description:
            `Public, zero-auth, CORS-enabled (\`Access-Control-Allow-Origin: ${LIBRARY_CORS.allowOrigin}\`), edge-cached (1h) catalog of the Open .leaf Library hosted on R2. Includes pack IDs, categories, licenses, chapter shard count, and query bounds.`,
          security: [],
          parameters: [
            {
              name: "category",
              in: "query",
              required: false,
              schema: { type: "string", enum: [...LIBRARY_CATEGORIES] },
            },
            {
              name: "q",
              in: "query",
              required: false,
              description: "Case-insensitive text filter on pack ID, title, author, or description (max 120 chars).",
              schema: { type: "string", maxLength: 120 },
            },
          ],
          responses: {
            "200": {
              description: "Library catalog JSON with packs, totals, endpoints, and limits.",
              headers: { "Access-Control-Allow-Origin": { $ref: "#/components/headers/CorsAllowOrigin" } },
              content: { "application/json": { schema: { $ref: "#/components/schemas/LibraryCatalogResponse" } } },
            },
            "429": LIB_RATE_LIMITED(`Per-IP GET rate limit exceeded (${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min).`),
            "503": LIB_JSON_ERROR("Library catalog or storage temporarily unavailable."),
          },
        },
      },
      "/v1/library/passage/{ref}": {
        get: {
          tags: ["Library"],
          operationId: "getLibraryPassage",
          summary: "Query merged notes, xrefs, and chains across the Open .leaf Library for any Scripture passage",
          description:
            `Parses any OSIS (\`ROM.8.28\`, \`PSA.23\`) or human (\`Romans 8:28-30\`) reference via single-source Rust WASM, reads pre-merged R2 chapter shards (public static URL \`GET /library/chapters/{BOOK}.{CH}.leaf\`, served gzip/br-compressed), and returns JSON or lossless canonical \`.leaf\` (\`?format=leaf\` or \`Accept: text/plain\`). CORS \`${LIBRARY_CORS.allowOrigin}\`, edge-cached 24h.`,
          security: [],
          parameters: [
            { name: "ref", in: "path", required: true, schema: { type: "string", maxLength: 80, example: "ROM.8.28" } },
            {
              name: "target",
              in: "query",
              required: false,
              schema: { type: "string", enum: [...LIBRARY_PASSAGE_TARGETS], default: "artifacts" },
            },
            {
              name: "packs",
              in: "query",
              required: false,
              description: `Comma-separated pack IDs (up to ${LIBRARY_API_LIMITS.maxPackIdsPerQuery} in chapter scope; up to ${LIBRARY_API_LIMITS.maxPackFilesPerQuery} pack files in pack-scoped mode; omit for all packs).`,
              schema: { type: "string", example: "john-calvin,tsk" },
            },
            { name: "category", in: "query", required: false, schema: { type: "string", enum: [...LIBRARY_CATEGORIES] } },
            { name: "by", in: "query", required: false, description: "Actor filter (supports `*` wildcards, e.g. `source:john-calvin*`).", schema: { type: "string", maxLength: 64 } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: LIBRARY_API_LIMITS.maxLimit, default: LIBRARY_API_LIMITS.defaultLimit } },
            { name: "format", in: "query", required: false, schema: { type: "string", enum: ["json", "leaf"], default: "json" } },
          ],
          responses: {
            "200": {
              description: "Merged passage results as JSON or plain-text `.leaf`.",
              headers: LIB_CORS_OK_HEADERS,
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/LibraryQueryResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "400": LIB_JSON_ERROR("Unrecognized Scripture reference or unknown pack ID."),
            "422": LIB_JSON_ERROR(`Scope exceeds per-query budget (max ${LIBRARY_API_LIMITS.maxChaptersPerQuery} chapters / ${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB raw).`),
            "429": LIB_RATE_LIMITED(`Per-IP GET rate limit exceeded (${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min).`),
          },
        },
      },
      "/v1/library/lexicon": {
        get: {
          tags: ["Library"],
          operationId: "searchLibraryLexicon",
          summary: "Search all 13,282 Greek & Hebrew Strong's lexicon entries",
          description:
            `Public, zero-auth, CORS \`${LIBRARY_CORS.allowOrigin}\`, edge-cached (24h) search over the OpenScriptures Strong's Greek (\`G1\`–\`G5624\`) and Hebrew (\`H1\`–\`H8674\`) lexicon enriched with BSB occurrence counts and sample verse references.`,
          security: [],
          parameters: [
            { name: "q", in: "query", required: false, description: "Keyword, transliteration, lemma, or Strong's code (max 120 chars).", schema: { type: "string", maxLength: 120, example: "grace" } },
            { name: "lang", in: "query", required: false, schema: { type: "string", enum: ["greek", "hebrew"] } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: LIBRARY_API_LIMITS.maxLexiconLimit, default: LIBRARY_API_LIMITS.defaultLexiconLimit } },
          ],
          responses: {
            "200": {
              description: "Matching Strong's lexicon entries with definitions, derivations, occurrence counts, and ready-to-paste `.leaf` rules.",
              headers: LIB_CORS_OK_HEADERS,
              content: { "application/json": { schema: { $ref: "#/components/schemas/LibraryLexiconSearchResponse" } } },
            },
            "429": LIB_RATE_LIMITED(`Per-IP GET rate limit exceeded (${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min).`),
          },
        },
      },
      "/v1/library/lexicon/{code}": {
        get: {
          tags: ["Library"],
          operationId: "getLibraryLexiconEntry",
          summary: "Look up a single Greek or Hebrew Strong's lexicon entry by code",
          security: [],
          parameters: [{ name: "code", in: "path", required: true, schema: { type: "string", example: "G5485" } }],
          responses: {
            "200": {
              description: "Strong's entry with lemma, transliteration, gloss, definition, derivation, occurrences, sampleRefs, and leafRule.",
              headers: LIB_CORS_OK_HEADERS,
              content: { "application/json": { schema: { $ref: "#/components/schemas/LibraryLexiconEntryResponse" } } },
            },
            "400": LIB_JSON_ERROR("Invalid Strong's code format."),
            "404": LIB_JSON_ERROR("Strong's code not found."),
            "429": LIB_RATE_LIMITED(`Per-IP GET rate limit exceeded (${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min).`),
          },
        },
      },
      "/v1/library/interlinear": {
        get: {
          tags: ["Library"],
          operationId: "getLibraryInterlinearByQuery",
          summary: "Fetch word-level BSB + KJV Strong's interlinear via `?ref=` query parameter",
          description:
            `Query-parameter alias of \`GET /v1/library/interlinear/{ref}\` (up to ${LIBRARY_API_LIMITS.maxInterlinearVerses} verses / 1 chapter). CORS \`${LIBRARY_CORS.allowOrigin}\`, edge-cached 24h.`,
          security: [],
          parameters: [{ name: "ref", in: "query", required: true, schema: { type: "string", example: "ROM.8.28" } }],
          responses: {
            "200": {
              description: "Verse-by-verse BSB/KJV text with enriched word-level Greek/Hebrew Strong's tokens.",
              headers: LIB_CORS_OK_HEADERS,
              content: { "application/json": { schema: { $ref: "#/components/schemas/LibraryInterlinearResponse" } } },
            },
            "400": LIB_JSON_ERROR("Missing or unrecognized Scripture reference."),
            "422": LIB_JSON_ERROR(`Reference exceeds ${LIBRARY_API_LIMITS.maxInterlinearVerses}-verse single-chapter limit.`),
            "429": LIB_RATE_LIMITED(`Per-IP GET rate limit exceeded (${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min).`),
          },
        },
      },
      "/v1/library/interlinear/{ref}": {
        get: {
          tags: ["Library"],
          operationId: "getLibraryInterlinear",
          summary: "Fetch CC0 BSB + KJV text with word-level aligned Greek/Hebrew Strong's tokens",
          description:
            `Accepts any OSIS (\`ROM.8.28\`, \`PSA.23\`) or human (\`Romans 8:28-30\`) reference up to ${LIBRARY_API_LIMITS.maxInterlinearVerses} verses (1 chapter). Also accepts \`GET /v1/library/interlinear?ref=ROM.8.28\`. CORS \`${LIBRARY_CORS.allowOrigin}\`, edge-cached 24h.`,
          security: [],
          parameters: [{ name: "ref", in: "path", required: true, schema: { type: "string", example: "ROM.8.28" } }],
          responses: {
            "200": {
              description: "Verse-by-verse BSB/KJV text with enriched word-level Greek/Hebrew Strong's tokens.",
              headers: LIB_CORS_OK_HEADERS,
              content: { "application/json": { schema: { $ref: "#/components/schemas/LibraryInterlinearResponse" } } },
            },
            "400": LIB_JSON_ERROR("Unrecognized Scripture reference."),
            "422": LIB_JSON_ERROR(`Reference exceeds ${LIBRARY_API_LIMITS.maxInterlinearVerses}-verse single-chapter limit.`),
            "429": LIB_RATE_LIMITED(`Per-IP GET rate limit exceeded (${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min).`),
          },
        },
      },
      "/mcp/public": {
        post: {
          tags: ["MCP"],
          operationId: "mcpPublicRpc",
          summary: "Zero-auth public read-only Streamable HTTP MCP server (MCP 2025-06-18)",
          description:
            `Connect any LLM client with zero login to access ${PUBLIC_MCP_TOOL_NAMES.length} read-only tools: ${publicToolsList}. Rate-limited to ${LIBRARY_API_LIMITS.postRateLimitPerMinute} req/min/IP.`,
          security: [],
          responses: {
            "200": { description: "JSON-RPC 2.0 response or batch array.", content: { "application/json": { schema: { type: "object" } } } },
            "400": { description: "Invalid JSON-RPC payload.", content: { "application/json": { schema: { type: "object" } } } },
            "413": { description: `Request body exceeds ${Math.round(LIBRARY_API_LIMITS.maxPostBodyBytes / 1024)} KB limit.`, content: { "application/json": { schema: { type: "object" } } } },
            "429": { description: `Per-IP rate limit exceeded (${LIBRARY_API_LIMITS.postRateLimitPerMinute}/min).`, content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      },
      "/v1/library/query": {
        get: {
          tags: ["Library"],
          operationId: "queryLibraryGet",
          summary: "Evaluate full Interleaf Query Language (QL) — SQL for Scripture + Personal Study (edge-cached)",
          description:
            `Runs canonical Rust \`interleaf-core\` Part II QL (\`verses\`, \`chapters\`, \`notes\`, \`xrefs\`, \`chains\`, \`artifacts\`, \`where\`, \`group by\`, \`order by\`, \`limit\`, \`strongs = G4151\`, \`ref in\`, \`links in\`, \`NT -> OT\`, \`by =\`, \`contains\`, boolean logic) over the 31,086-verse BSB/KJV+Strong's corpus, 1,338 chapter shards (all 49 packs), whole-Bible global \`chains\` & typed \`xrefs\`, automatic \`by = source:*\` packs, or explicit \`packs\`. CORS \`${LIBRARY_CORS.allowOrigin}\`, edge-cached 1h.`,
          security: [],
          parameters: [
            { name: "q", in: "query", required: true, description: `Interleaf QL expression (max ${LIBRARY_API_LIMITS.maxQueryLength} chars).`, schema: { type: "string", maxLength: LIBRARY_API_LIMITS.maxQueryLength, example: 'notes where ref in ROM.8 and text contains "adoption" group by by' } },
            {
              name: "packs",
              in: "query",
              required: false,
              description: `Comma-separated pack IDs (up to ${LIBRARY_API_LIMITS.maxPackIdsPerQuery} in chapter scope; up to ${LIBRARY_API_LIMITS.maxPackFilesPerQuery} pack files / ${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB raw in whole-Bible pack scope; omit or \`*\` for all packs within chapter scope).`,
              schema: { type: "string" },
            },
            { name: "category", in: "query", required: false, schema: { type: "string", enum: [...LIBRARY_CATEGORIES] } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: LIBRARY_API_LIMITS.maxLimit, default: LIBRARY_API_LIMITS.defaultLimit } },
            { name: "format", in: "query", required: false, schema: { type: "string", enum: ["json", "leaf"], default: "json" } },
          ],
          responses: {
            "200": {
              description: "Interleaf QL JSON result (with `groups` when `group by` is present) or canonical merged `.leaf`.",
              headers: LIB_CORS_OK_HEADERS,
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/LibraryQueryResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "400": LIB_JSON_ERROR("Invalid Interleaf QL syntax or unknown pack."),
            "422": LIB_JSON_ERROR(`Unbounded query or budget exceeded (max ${LIBRARY_API_LIMITS.maxChaptersPerQuery} chapters / ${LIBRARY_API_LIMITS.maxPackFilesPerQuery} pack files / ${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB raw).`),
            "429": LIB_RATE_LIMITED(`Per-IP GET rate limit exceeded (${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min).`),
          },
        },
        post: {
          tags: ["Library"],
          operationId: "queryLibraryPost",
          summary: "Evaluate full Interleaf QL across any combination of library packs plus optional inline `.leaf`",
          description:
            `Uncacheable POST variant (rate-limited to ${LIBRARY_API_LIMITS.postRateLimitPerMinute}/min/IP, CORS \`${LIBRARY_CORS.allowOrigin}\`) that also accepts caller-supplied inline \`.leaf\` (\`leaf\`, up to ${Math.round(LIBRARY_API_LIMITS.maxInlineLeafBytes / 1024)} KB) merged alongside library chapters or packs. Pass \`packs: []\` with \`leaf\` for stateless inline-only QL evaluation.`,
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["query"],
                  properties: {
                    query: { type: "string", maxLength: LIBRARY_API_LIMITS.maxQueryLength, example: 'notes where ref in ROM.8 and text contains "adoption" group by by' },
                    packs: {
                      type: "array",
                      items: { type: "string" },
                      maxItems: LIBRARY_API_LIMITS.maxPackIdsPerQuery,
                      description: `Up to ${LIBRARY_API_LIMITS.maxPackIdsPerQuery} pack IDs in chapter-scoped queries; up to ${LIBRARY_API_LIMITS.maxPackFilesPerQuery} pack files (${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB raw) in whole-Bible pack-scoped queries. Omit for all packs in chapter scope; pass \`[]\` for inline-only.`,
                    },
                    category: { type: "string", enum: [...LIBRARY_CATEGORIES] },
                    leaf: { type: "string", maxLength: LIBRARY_API_LIMITS.maxInlineLeafBytes, description: `Optional inline \`.leaf\` snippet (<= ${Math.round(LIBRARY_API_LIMITS.maxInlineLeafBytes / 1024)} KB) merged with library packs.` },
                    limit: { type: "integer", minimum: 1, maximum: LIBRARY_API_LIMITS.maxLimit, default: LIBRARY_API_LIMITS.defaultLimit },
                    format: { type: "string", enum: ["json", "leaf"], default: "json" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Interleaf QL JSON result or lossless canonical `.leaf`.",
              headers: LIB_CORS_OK_HEADERS,
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/LibraryQueryResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "400": LIB_JSON_ERROR("Invalid JSON, query syntax, or unknown pack."),
            "413": LIB_JSON_ERROR(`Body exceeds ${Math.round(LIBRARY_API_LIMITS.maxPostBodyBytes / 1024)} KB or inline \`leaf\` exceeds ${Math.round(LIBRARY_API_LIMITS.maxInlineLeafBytes / 1024)} KB.`),
            "422": LIB_JSON_ERROR(`Query exceeds per-request chapter (${LIBRARY_API_LIMITS.maxChaptersPerQuery}), pack file (${LIBRARY_API_LIMITS.maxPackFilesPerQuery}), or raw-byte (${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB) limits.`),
            "429": LIB_RATE_LIMITED(`Per-IP POST rate limit exceeded (${LIBRARY_API_LIMITS.postRateLimitPerMinute}/min).`),
          },
        },
      },
      "/v1/leaf": {
        get: {
          tags: ["Leaf"],
          operationId: "getLeaf",
          summary: "Read, export, or query the user's .leaf study file",
          description:
            "Negotiates representation via `Accept` (`text/plain`, `application/json`, `text/markdown`) or executes a Part II `.leaf` query when `?q=` is provided. Returns `ETag: \"<leaf_rev>\"` and `304 Not Modified` when `If-None-Match` matches. Also accepts WebSocket upgrades with subprotocol `interleaf-poke-v1` (browsers pass `token.<sv2>` as a second subprotocol; native/CLI clients can pass `Authorization: Bearer <sv2>`). Sends an initial `{\"rev\": N}` on connect, pushes `{\"rev\": N}` whenever `.leaf` changes, responds to `\"ping\"` or `{\"type\":\"ping\"}` with `{\"type\":\"pong\",\"rev\":N}`, and closes with code `4001` when the token is revoked or expired.",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
          parameters: [
            {
              name: "Accept",
              in: "header",
              required: false,
              description: "Response format: `text/plain` (default raw .leaf), `application/json` (SPEC.md ParsedDocument AST), or `text/markdown`.",
              schema: {
                type: "string",
                enum: ["text/plain", "application/json", "text/markdown"],
                default: "text/plain",
              },
            },
            {
              name: "If-None-Match",
              in: "header",
              required: false,
              description: "Previously observed ETag (e.g. `\"14\"`). Returns `304 Not Modified` if unchanged.",
              schema: { type: "string" },
            },
            {
              name: "canonical",
              in: "query",
              required: false,
              description: "When `1` and returning `text/plain`, canonically formats and sorts the `.leaf` output.",
              schema: { type: "string", enum: ["1"] },
            },
            {
              name: "wikilinks",
              in: "query",
              required: false,
              description: "When `1` and `Accept: text/markdown`, emits Obsidian `[[REF]]` wikilinks.",
              schema: { type: "string", enum: ["1"] },
            },
            {
              name: "q",
              in: "query",
              required: false,
              description: "Optional Part II `.leaf` query expression (e.g. `notes where ref in ROM.8 and trusted = false`). Always returns JSON.",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Current `.leaf` study file, parsed AST, Markdown export, or query results.",
              headers: {
                ETag: {
                  description: "Quoted monotonic `.leaf` revision (unaffected by non-.leaf sidecars).",
                  schema: { type: "string", example: '"14"' },
                },
                Vary: { schema: { type: "string", example: "Accept" } },
              },
              content: {
                "text/plain": {
                  schema: { type: "string" },
                  example: 'title "Romans Study"\nv11n eng\nby human:dylan\n\n@ROM.8.28\n  mark gold\n',
                },
                "application/json": {
                  schema: {
                    oneOf: [
                      { $ref: "#/components/schemas/ParsedDocument" },
                      { $ref: "#/components/schemas/QueryResult" },
                    ],
                  },
                },
                "text/markdown": {
                  schema: { type: "string" },
                },
              },
            },
            "304": { description: "Not Modified (`If-None-Match` matched current `leaf_rev`)." },
            "400": { description: "Invalid query expression.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "401": { description: "Missing or invalid Bearer token." },
            "403": { description: "Token lacks read scope (`leaf:read`, `leaf:propose`, `leaf:write`, or `read`)." },
          },
        },
        head: {
          tags: ["Leaf"],
          operationId: "headLeaf",
          summary: "Check current .leaf revision ETag without downloading the body",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
          parameters: [
            {
              name: "If-None-Match",
              in: "header",
              required: false,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Current ETag and byte length in headers.",
              headers: {
                ETag: { schema: { type: "string", example: '"14"' } },
              },
            },
            "304": { description: "Not Modified." },
            "401": { description: "Unauthorized." },
          },
        },
        patch: {
          tags: ["Leaf"],
          operationId: "patchLeaf",
          summary: "Merge a .leaf fragment (text/plain) or apply structured line-preserving edits (application/json)",
          description:
            "Supports two content-negotiated write modes without requiring a prior `GET` or client-side `.leaf` serialization: (1) `Content-Type: text/plain` performs a deterministic additive union merge of a `.leaf` fragment (`leaf:propose` requires `by ai:<id>`, `by tool:<id>`, `by source:<id>`, or mediated `[via tool:<id>]` / `[via ai:<id>]` with no `verified` stamp; `leaf:write` defaults omitted `by` to the owner). (2) `Content-Type: application/json` applies structured `ops` (`mark.set`, `mark.remove`, `note.set`, `note.remove`, `read.set`, `read.clearPlan`, `xref.add`, `xref.remove`, `library.rename`) via Interleaf's line-preserving Rust core—preserving `#` comments, original block order, and unverified/AI/capture proposals—requiring `leaf:write` or matching granular write scope (`highlights:write`, `notes:write`, `schedules:write`).",
          security: [
            { bearerAuth: [] },
            { oauth2: ["leaf:propose"] },
            { oauth2: ["leaf:write"] },
            { oauth2: ["highlights:write"] },
            { oauth2: ["notes:write"] },
            { oauth2: ["schedules:write"] },
          ],
          parameters: [
            {
              name: "If-Match",
              in: "header",
              required: false,
              description: "Optional quoted ETag revision on JSON `ops` writes; returns `412 Precondition Failed` with the current `ETag` if the remote `.leaf` file changed.",
              schema: { type: "string" },
            },
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              description: "Optional caller-generated key to deduplicate retries safely.",
              schema: { type: "string" },
            },
            {
              name: "Accept",
              in: "header",
              required: false,
              description: "Use `application/json` (default) for metadata or `text/plain` to receive the updated `.leaf` source.",
              schema: { type: "string", enum: ["application/json", "text/plain"] },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "text/plain": {
                schema: { type: "string" },
                example: 'by ai:study-agent\n\n@ROM.8.28\n  xref -> GEN.50.20 [rel parallel]\n  note "Echoes Joseph\'s confession of providence."\n',
              },
              "application/json": {
                schema: { $ref: "#/components/schemas/PatchOpsRequest" },
                example: {
                  ops: [
                    { op: "mark.set", refs: ["ROM.8.1"], style: "gold", tags: ["#assurance"] },
                    { op: "note.set", ref: "ROM.8.1", text: "Forensic acquittal in Christ." },
                  ],
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Fragment merged or structured operations applied.",
              headers: {
                ETag: { schema: { type: "string", example: '"15"' } },
                "X-Leaf-Strategy": {
                  description: "`union` (text/plain merge), `ops` (JSON structured edits), `unchanged`, or `duplicate`.",
                  schema: { type: "string", example: "ops" },
                },
              },
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/PatchResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "400": { description: "Empty fragment or malformed JSON body.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "401": { description: "Unauthorized." },
            "403": { description: "Insufficient scope or `leaf:propose` blame violation (e.g., forging `human:*`, stamping `verified`, or calling JSON `ops` with `leaf:propose` only).", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "412": {
              description: "Precondition Failed (`If-Match` did not match current `leaf_rev` on a JSON `ops` write). Returns JSON `STALE_ETAG` by default or raw `.leaf` text when `Accept: text/plain`.",
              headers: { ETag: { schema: { type: "string", example: '"16"' } } },
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/StaleEtagResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "413": { description: "Payload exceeds 8 MB limit." },
            "422": { description: "`.leaf` syntax/validation error or invalid reference/operation in `ops`.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
          },
        },
        put: {
          tags: ["Leaf"],
          operationId: "putLeaf",
          summary: "Replace or edit the .leaf document with optimistic concurrency",
          description:
            "Commits a full `.leaf` document requiring `If-Match: \"<leaf_rev>\"` (`428` if missing). Fast-forwards at current `leaf_rev`, performs a server-side Rust WASM 3-way semantic merge across the byte-budgeted revision ring buffer (up to 64 revisions), blocks accidental catastrophic shrinks (`>= 20` entries and `>= 25%` drop) with `409 Conflict` unless `X-Leaf-Allow-Shrink: true` is sent (pinning one pre-shrink recovery snapshot outside the sliding window), or returns `412 Precondition Failed` with current `.leaf` source and `ETag`.",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:write"] }],
          parameters: [
            {
              name: "If-Match",
              in: "header",
              required: true,
              description: "Quoted ETag revision obtained from a prior `GET` or write (e.g. `\"14\"`).",
              schema: { type: "string" },
            },
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              schema: { type: "string" },
            },
            {
              name: "X-Leaf-Allow-Shrink",
              in: "header",
              required: false,
              description: "Set to `true` to explicitly confirm a catastrophic shrink (dropping >=20 entries and >=25% of the study).",
              schema: { type: "string", enum: ["true", "1"] },
            },
            {
              name: "Accept",
              in: "header",
              required: false,
              schema: { type: "string", enum: ["application/json", "text/plain"] },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "text/plain": { schema: { type: "string" } },
            },
          },
          responses: {
            "200": {
              description: "Committed (fast-forward or server 3-way merge).",
              headers: {
                ETag: { schema: { type: "string", example: '"16"' } },
                "X-Leaf-Strategy": { schema: { type: "string", example: "fast-forward" } },
              },
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/PutResponse" } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires `leaf:write` scope." },
            "409": {
              description: "Catastrophic shrink blocked (`code: SHRINK_GUARD`). Re-send with `X-Leaf-Allow-Shrink: true` if the large deletion is intentional.",
              headers: { ETag: { schema: { type: "string" } } },
              content: { "application/json": { schema: { $ref: "#/components/schemas/ShrinkGuardResponse" } } },
            },
            "412": {
              description: "Base revision outside the byte-budgeted revision merge window. Response body contains current `.leaf` text and `ETag` header.",
              headers: { ETag: { schema: { type: "string" } } },
              content: { "text/plain": { schema: { type: "string" } } },
            },
            "422": { description: "Validation failed.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } },
            "428": { description: "Missing required `If-Match` header." },
          },
        },
      },
      "/mcp": {
        post: {
          tags: ["MCP"],
          operationId: "mcpRpc",
          summary: "Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint",
          description:
            `Exposes ${PRIVATE_MCP_TOOL_NAMES.length} Interleaf tools (${privateToolsList}), resources (\`leaf://me/study.leaf\`, \`leaf://me/study.json\`, \`leaf://me/study.md\`), and study prompts over MCP Streamable HTTP. Unauthenticated requests return \`401\` with RFC 9728 \`WWW-Authenticate\` discovery pointing to \`/.well-known/oauth-protected-resource\`.`,
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read", "leaf:propose"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["jsonrpc", "method"],
                  properties: {
                    jsonrpc: { type: "string", const: "2.0" },
                    id: { oneOf: [{ type: "string" }, { type: "integer" }, { type: "null" }] },
                    method: { type: "string", example: "tools/list" },
                    params: { type: "object" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "JSON-RPC 2.0 response.", content: { "application/json": { schema: { type: "object" } } } },
            "202": { description: "Accepted notification (no JSON-RPC id)." },
            "401": {
              description: "Unauthorized. Includes RFC 9728 `WWW-Authenticate` header for automatic OAuth 2.1 + PKCE discovery.",
            },
          },
        },
      },
      "/api/me/live-shares": {
        get: {
          tags: ["Sync"],
          operationId: "listLiveShares",
          summary: "List active Live Space read-only links for the signed-in study",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
          responses: {
            "200": { description: "Active Live Space links.", content: { "application/json": { schema: { type: "object" } } } },
            "401": { description: "Unauthorized." },
          },
        },
        post: {
          tags: ["Sync"],
          operationId: "createLiveShare",
          summary: "Create a revocable zero-hop Live Space link (`lf1.<userId>.<secret>`) over full, book, chapter, or query scope",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    scopeKind: { type: "string", enum: ["full", "chapter", "book", "query"] },
                    scopeRef: { type: "string", example: "#romans-2027" },
                    title: { type: "string", example: "Romans — Spring 2027" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Created Live Space link.", content: { "application/json": { schema: { type: "object" } } } },
            "400": { description: "Invalid scope or query." },
            "401": { description: "Unauthorized." },
          },
        },
      },
      "/live/{token}.leaf": {
        get: {
          tags: ["Sync"],
          operationId: "getPublicLiveSpace",
          summary: "Fetch a public unlisted Live Space as canonical plain-text `.leaf` with `ETag` caching",
          parameters: [
            { name: "token", in: "path", required: true, schema: { type: "string", example: "lf1.u_xxx.yyy" } },
            { name: "If-None-Match", in: "header", required: false, schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Canonical sliced `.leaf` text (`Access-Control-Allow-Origin: *`, `X-Robots-Tag: noindex, nofollow`).",
              headers: { ETag: { schema: { type: "string" } } },
              content: { "text/plain": { schema: { type: "string" } } },
            },
            "304": { description: "Not Modified." },
            "404": { description: "Live Space not found or revoked." },
          },
        },
      },
      "/api/me/grants": {
        get: {
          tags: ["Auth"],
          operationId: "listGrants",
          summary: "List active OAuth integrations and User API Keys (account.route.bible or first-party Interleaf session)",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": {
              description: "Active integrations list (`kind: \"api_key\" | \"oauth\"`, `current`, `scopes`, `createdAt`, `expiresAt`, `lastUsedAt`, `deviceLabel`).",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires owner (`*`) or first-party Interleaf / route.bible session." },
          },
        },
        post: {
          tags: ["Auth"],
          operationId: "createPersonalAccessToken",
          summary: "Mint a scoped User API Key (`pat:<name>`) for third-party apps, scripts, CLI, or MCP",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["name"],
                  properties: {
                    name: { type: "string", minLength: 1, maxLength: 60, example: "flat-list-reader" },
                    scopes: {
                      type: "array",
                      items: { type: "string", enum: ["leaf:read", "leaf:propose", "leaf:write", "read"] },
                      default: ["leaf:read"],
                    },
                    ttlDays: { type: "integer", minimum: 1, maximum: 365, default: 365 },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Minted User API Key (token is shown once).", content: { "application/json": { schema: { type: "object" } } } },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires owner (`*`) or first-party Interleaf / route.bible session within granted scopes." },
          },
        },
      },
      "/api/me/grants/{id}": {
        patch: {
          tags: ["Auth"],
          operationId: "updateGrant",
          summary: "Update scopes on an OAuth integration or rename/re-scope/rotate a User API Key",
          security: [{ bearerAuth: [] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    name: { type: "string", minLength: 1, maxLength: 60 },
                    scopes: { type: "array", items: { type: "string" } },
                    rotate: { type: "boolean", description: "When true on an API key, replaces its secret and returns the new `token` once." },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Updated integration metadata (and rotated `token` when `rotate: true`).", content: { "application/json": { schema: { type: "object" } } } },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires owner (`*`) or first-party session within granted scopes." },
            "404": { description: "Integration not found." },
          },
        },
        delete: {
          tags: ["Auth"],
          operationId: "revokeGrant",
          summary: "Revoke any OAuth integration or User API Key immediately",
          security: [{ bearerAuth: [] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "Integration revoked and active WebSockets closed." },
            "401": { description: "Unauthorized." },
            "403": { description: "Requires owner (`*`) or first-party Interleaf / route.bible session." },
          },
        },
      },
      "/.well-known/oauth-authorization-server": {
        get: {
          tags: ["Auth"],
          operationId: "oauthAuthorizationServerMetadata",
          summary: "RFC 8414 OAuth 2.1 Authorization Server Metadata",
          security: [],
          responses: {
            "200": { description: "Authorization server metadata JSON.", content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      },
      "/.well-known/oauth-protected-resource": {
        get: {
          tags: ["Auth"],
          operationId: "oauthProtectedResourceMetadata",
          summary: "RFC 9728 OAuth 2.0 Protected Resource Metadata (MCP discovery)",
          security: [],
          responses: {
            "200": { description: "Protected resource metadata JSON.", content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      },
      "/auth/me": {
        get: {
          tags: ["Auth"],
          operationId: "getAuthMe",
          summary: "Inspect the authenticated user identity and granted token scopes",
          description:
            "Works with any valid OAuth 2.1 access token or scoped User API Key (`sv2.*`). Clients call this up front to detect `leaf:read` vs `leaf:propose` vs `leaf:write` capabilities.",
          security: [{ bearerAuth: [] }, { oauth2: ["leaf:read"] }],
          responses: {
            "200": {
              description: "Authenticated user and granted scopes.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["user", "scopes"],
                    properties: {
                      user: {
                        type: "object",
                        required: ["id", "email", "name"],
                        properties: {
                          id: { type: "string", example: "u_xxx" },
                          email: { type: ["string", "null"] },
                          name: { type: "string", example: "Dylan" },
                        },
                      },
                      scopes: {
                        type: "array",
                        items: { type: "string" },
                        example: ["leaf:write"],
                      },
                    },
                  },
                },
              },
            },
            "401": { description: "Missing or invalid Bearer token." },
          },
        },
      },
      "/oauth/authorize": {
        get: {
          tags: ["Auth"],
          operationId: "oauthAuthorize",
          summary: "OAuth 2.1 + PKCE (S256) interactive authorization endpoint",
          description:
            "Starts browser consent and redirects to `redirect_uri?code=...&state=...` on approval. Third-party HTTPS apps must pass an HTTPS URL `client_id` whose exact origin matches `redirect_uri` (use HTTPS Universal Links / App Links on mobile; third-party custom URL schemes are rejected). Local/CLI apps may use `http://127.0.0.1` or `http://localhost` loopback redirects or stateless `POST /oauth/register`.",
          security: [],
          parameters: [
            { name: "client_id", in: "query", required: true, schema: { type: "string", example: "https://your-app.com" } },
            { name: "redirect_uri", in: "query", required: true, schema: { type: "string", format: "uri", example: "https://your-app.com/oauth/callback" } },
            { name: "response_type", in: "query", required: true, schema: { type: "string", enum: ["code"] } },
            { name: "scope", in: "query", required: false, description: "Space-delimited scopes (`leaf:read`, `leaf:propose`, `leaf:write`, or granular `highlights:write`, `notes:write`, `schedules:write`).", schema: { type: "string", default: "read" } },
            { name: "code_challenge", in: "query", required: true, description: "Base64url SHA-256 PKCE challenge (43–128 chars).", schema: { type: "string" } },
            { name: "code_challenge_method", in: "query", required: true, schema: { type: "string", enum: ["S256"] } },
            { name: "state", in: "query", required: true, description: "Opaque CSRF state value (1–512 chars).", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "HTML consent screen (or JSON preview when `Accept: application/json`)." },
            "400": { description: "Invalid `client_id`, `redirect_uri`, `scope`, `code_challenge`, or `state`." },
          },
        },
      },
      "/oauth/token": {
        post: {
          tags: ["Auth"],
          operationId: "oauthToken",
          summary: "Exchange an authorization code or rotate a refresh token",
          description:
            "Accepts `application/x-www-form-urlencoded` or `application/json`. `refresh_token` grants rotate the refresh token on every call and require the matching `client_id`.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/x-www-form-urlencoded": {
                schema: { $ref: "#/components/schemas/OAuthTokenRequest" },
              },
              "application/json": {
                schema: { $ref: "#/components/schemas/OAuthTokenRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Issued Bearer access token (`sv2.*`, 90d TTL) and rotating refresh token (`svr2.*`, 365d TTL).",
              content: { "application/json": { schema: { $ref: "#/components/schemas/OAuthTokenResponse" } } },
            },
            "400": { description: "`invalid_request`, `invalid_grant`, or `unsupported_grant_type`." },
            "429": { description: "Rate limited (`temporarily_unavailable`)." },
          },
        },
      },
      "/oauth/revoke": {
        post: {
          tags: ["Auth"],
          operationId: "oauthRevoke",
          summary: "Revoke an OAuth 2.1 access token (`sv2.*`) or refresh token (`svr2.*`)",
          description:
            "Revokes the Bearer token in `Authorization` or the `token` field in a form/JSON body and closes active WebSockets for that grant.",
          security: [],
          requestBody: {
            required: false,
            content: {
              "application/x-www-form-urlencoded": {
                schema: { type: "object", properties: { token: { type: "string" } } },
              },
              "application/json": {
                schema: { type: "object", properties: { token: { type: "string" } } },
              },
            },
          },
          responses: {
            "200": { description: "Revoked (idempotent `{}`)." },
          },
        },
      },
      "/oauth/register": {
        post: {
          tags: ["Auth"],
          operationId: "oauthDynamicClientRegister",
          summary: "Stateless RFC 7591 OAuth 2.1 Dynamic Client Registration for MCP & public PKCE clients",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["redirect_uris"],
                  properties: {
                    client_name: { type: "string", example: "Claude" },
                    redirect_uris: {
                      type: "array",
                      minItems: 1,
                      items: { type: "string", format: "uri" },
                    },
                    token_endpoint_auth_method: { type: "string", default: "none" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Stateless public PKCE client registration response.", content: { "application/json": { schema: { type: "object" } } } },
            "400": { description: "Invalid redirect_uris." },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "sv2.<userId>.<secret>",
          description: "OAuth 2.1 access token or Personal Access Token minted via `POST /api/me/grants`.",
        },
        oauth2: {
          type: "oauth2",
          description: "Stateless OAuth 2.1 + PKCE S256 (supports URL-as-client_id, loopback RFC 8252, and stateless `/oauth/register`).",
          flows: {
            authorizationCode: {
              authorizationUrl: `${cleanOrigin}/oauth/authorize`,
              tokenUrl: `${cleanOrigin}/oauth/token`,
              scopes: {
                "leaf:read": "Read, export, and query your personal .leaf study file",
                "leaf:propose": "Read your .leaf file and append strictly attributed AI/source proposals (cannot edit, delete, or verify human artifacts)",
                "leaf:write": "Full read and write access to your personal .leaf study file",
              },
            },
          },
        },
      },
      headers: {
        CorsAllowOrigin: {
          description: `Permissive browser CORS header (\`Access-Control-Allow-Origin: ${LIBRARY_CORS.allowOrigin}\`; allowed methods \`${LIBRARY_CORS.allowMethods}\`; allowed headers \`${LIBRARY_CORS.allowHeaders}\`).`,
          schema: { type: "string", const: LIBRARY_CORS.allowOrigin },
        },
        RateLimitLimit: {
          description: "Per-minute per-IP request allowance for this endpoint.",
          schema: { type: "string", example: String(LIBRARY_API_LIMITS.getRateLimitPerMinute) },
        },
        RetryAfter: {
          description: "Seconds to wait before retrying after a `429 Too Many Requests` response.",
          schema: { type: "string", example: "60" },
        },
      },
      schemas: {
        LibraryApiLimits: {
          type: "object",
          required: [
            "maxQueryLength",
            "maxInlineLeafBytes",
            "maxPostBodyBytes",
            "maxChaptersPerQuery",
            "maxPackFilesPerQuery",
            "maxPackIdsPerQuery",
            "maxRawBytesEvaluated",
            "maxLimit",
            "defaultLimit",
            "getRateLimitPerMinute",
            "postRateLimitPerMinute",
          ],
          properties: {
            maxQueryLength: { type: "integer", const: LIBRARY_API_LIMITS.maxQueryLength },
            maxInlineLeafBytes: { type: "integer", const: LIBRARY_API_LIMITS.maxInlineLeafBytes },
            maxPostBodyBytes: { type: "integer", const: LIBRARY_API_LIMITS.maxPostBodyBytes },
            maxChaptersPerQuery: { type: "integer", const: LIBRARY_API_LIMITS.maxChaptersPerQuery },
            maxPackFilesPerQuery: { type: "integer", const: LIBRARY_API_LIMITS.maxPackFilesPerQuery },
            maxPackIdsPerQuery: { type: "integer", const: LIBRARY_API_LIMITS.maxPackIdsPerQuery },
            maxRawBytesEvaluated: { type: "integer", const: LIBRARY_API_LIMITS.maxRawBytesEvaluated },
            maxLimit: { type: "integer", const: LIBRARY_API_LIMITS.maxLimit },
            defaultLimit: { type: "integer", const: LIBRARY_API_LIMITS.defaultLimit },
            maxLexiconLimit: { type: "integer", const: LIBRARY_API_LIMITS.maxLexiconLimit },
            defaultLexiconLimit: { type: "integer", const: LIBRARY_API_LIMITS.defaultLexiconLimit },
            maxInterlinearVerses: { type: "integer", const: LIBRARY_API_LIMITS.maxInterlinearVerses },
            getRateLimitPerMinute: { type: "integer", const: LIBRARY_API_LIMITS.getRateLimitPerMinute },
            postRateLimitPerMinute: { type: "integer", const: LIBRARY_API_LIMITS.postRateLimitPerMinute },
          },
        },
        LibraryErrorResponse: {
          type: "object",
          required: ["ok", "error"],
          properties: {
            ok: { type: "boolean", const: false },
            error: { type: "string" },
            hint: { type: "string" },
            limits: { $ref: "#/components/schemas/LibraryApiLimits" },
            parquetUrl: { type: "string", format: "uri" },
            retryAfter: { type: "integer" },
          },
        },
        LibraryQueryItem: {
          type: "object",
          required: ["kind", "id", "ref", "title", "snippet", "groupKey"],
          properties: {
            kind: { type: "string" },
            id: { type: "string" },
            ref: { type: "string" },
            toRef: { type: ["string", "null"] },
            title: { type: "string" },
            snippet: { type: "string" },
            style: { type: ["string", "null"] },
            rel: { type: ["string", "null"] },
            blame: { oneOf: [{ $ref: "#/components/schemas/Blame" }, { type: "null" }] },
            date: { type: ["string", "null"] },
            groupKey: { type: "string" },
            file: { type: ["string", "null"] },
            line: { type: ["integer", "null"] },
            sourceLine: { type: ["integer", "null"] },
            sourceFile: { type: ["string", "null"] },
            strongs: { type: "array", items: { type: "string" } },
          },
        },
        LibraryQueryResponse: {
          type: "object",
          required: ["ok", "target", "total", "totalBeforeLimit", "count", "items", "query", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            target: { type: "string" },
            groupBy: { type: ["string", "null"] },
            orderBy: {
              type: ["object", "null"],
              properties: {
                field: { type: "string" },
                direction: { type: "string", enum: ["asc", "desc"] },
              },
            },
            limit: { type: ["integer", "null"] },
            total: { type: "integer" },
            totalBeforeLimit: { type: "integer" },
            count: { type: "integer" },
            items: { type: "array", items: { $ref: "#/components/schemas/LibraryQueryItem" } },
            query: { type: "string" },
            groups: {
              type: "array",
              items: {
                type: "object",
                required: ["key", "count"],
                properties: {
                  key: { type: "string" },
                  count: { type: "integer" },
                },
              },
            },
            meta: {
              type: "object",
              required: ["engine", "mode", "chapters", "packsScanned", "r2Reads", "rawBytesEvaluated", "elapsedMs", "limits"],
              properties: {
                engine: { type: "string", const: "interleaf-core-wasm" },
                mode: { type: "string", enum: ["corpus", "chapters", "packs", "global-chains", "global-xrefs", "inline"] },
                chapters: { type: "array", items: { type: "string" } },
                packsScanned: { type: "integer" },
                r2Reads: { type: "integer" },
                rawBytesEvaluated: { type: "integer" },
                elapsedMs: { type: "integer" },
                ioMs: { type: "integer" },
                wasmMs: { type: "integer" },
                shardCache: { type: "string", enum: ["l1", "l2", "assets", "r2", "mixed", "none"] },
                corpusLoaded: { type: "boolean" },
                limits: { $ref: "#/components/schemas/LibraryApiLimits" },
              },
            },
          },
        },
        LibraryCatalogResponse: {
          type: "object",
          required: ["version", "updatedAt", "totals", "chaptersIndexed", "limits", "endpoints", "examples", "packs"],
          properties: {
            version: { type: "integer" },
            updatedAt: { type: "string" },
            totals: {
              type: "object",
              required: ["packs", "files", "notes", "xrefs", "chains", "rawBytes"],
              properties: {
                packs: { type: "integer" },
                files: { type: "integer" },
                notes: { type: "integer" },
                xrefs: { type: "integer" },
                chains: { type: "integer" },
                rawBytes: { type: "integer" },
              },
            },
            chaptersIndexed: { type: "integer" },
            limits: { $ref: "#/components/schemas/LibraryApiLimits" },
            endpoints: { type: "object" },
            examples: { type: "array", items: { type: "string" } },
            packs: {
              type: "array",
              items: {
                type: "object",
                required: ["id", "category", "title", "author", "by", "license", "kind", "notes", "xrefs", "chains", "rawBytes"],
                properties: {
                  id: { type: "string" },
                  category: { type: "string", enum: [...LIBRARY_CATEGORIES] },
                  title: { type: "string" },
                  shortTitle: { type: "string" },
                  author: { type: "string" },
                  by: { type: "string" },
                  description: { type: "string" },
                  license: { type: "string" },
                  licenseUrl: { type: ["string", "null"] },
                  upstreamUrl: { type: "string" },
                  kind: { type: "string", enum: ["single", "sharded"] },
                  notes: { type: "integer" },
                  xrefs: { type: "integer" },
                  chains: { type: "integer" },
                  rawBytes: { type: "integer" },
                  rawUrl: { type: ["string", "null"] },
                },
              },
            },
          },
        },
        LibraryLexiconEntry: {
          type: "object",
          required: ["code", "language", "lemma", "transliteration", "gloss", "definition", "occurrences", "sampleRefs"],
          properties: {
            code: { type: "string", example: "G5485" },
            language: { type: "string", enum: ["greek", "hebrew"] },
            lemma: { type: "string" },
            transliteration: { type: "string" },
            gloss: { type: "string" },
            definition: { type: "string" },
            derivation: { type: "string" },
            occurrences: { type: "integer" },
            sampleRefs: { type: "array", items: { type: "string" } },
            leafRule: { type: "string" },
          },
        },
        LibraryLexiconSearchResponse: {
          type: "object",
          required: ["ok", "source", "count", "entries"],
          properties: {
            ok: { type: "boolean", const: true },
            source: { type: "string" },
            query: { type: "string" },
            totalEntries: { type: "integer" },
            totalMatches: { type: "integer" },
            count: { type: "integer" },
            entries: { type: "array", items: { $ref: "#/components/schemas/LibraryLexiconEntry" } },
          },
        },
        LibraryLexiconEntryResponse: {
          type: "object",
          required: ["ok", "source", "entry"],
          properties: {
            ok: { type: "boolean", const: true },
            source: { type: "string" },
            entry: { $ref: "#/components/schemas/LibraryLexiconEntry" },
          },
        },
        LibraryInterlinearResponse: {
          type: "object",
          required: ["ok", "ref", "book", "source", "verseCount", "uniqueStrongsCount", "verses"],
          properties: {
            ok: { type: "boolean", const: true },
            ref: { type: "string", example: "ROM.8.28" },
            book: { type: "string", example: "ROM" },
            source: { type: "string" },
            verseCount: { type: "integer" },
            uniqueStrongsCount: { type: "integer" },
            verses: {
              type: "array",
              items: {
                type: "object",
                required: ["ref", "bsb", "kjv", "tokens"],
                properties: {
                  ref: { type: "string" },
                  bsb: { type: "string" },
                  kjv: { type: "string" },
                  tokens: {
                    type: "array",
                    items: {
                      type: "object",
                      required: ["phrase", "strongs", "language"],
                      properties: {
                        phrase: { type: "string" },
                        strongs: { type: "string" },
                        language: { type: "string", enum: ["greek", "hebrew"] },
                        lemma: { type: ["string", "null"] },
                        transliteration: { type: ["string", "null"] },
                        gloss: { type: ["string", "null"] },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        Blame: {
          type: "object",
          required: ["by", "status", "verifiedBy"],
          properties: {
            by: { type: "string", example: "ai:study-agent" },
            actorKind: { type: "string", enum: ["human", "source", "ai", "group", "rule", "tool"] },
            actorId: { type: "string" },
            via: { type: ["string", "null"], example: "tool:capture" },
            status: { type: "string", enum: ["proposed", "verified"] },
            verifiedBy: { type: ["string", "null"] },
            verifiedDate: { type: ["string", "null"] },
            date: { type: ["string", "null"] },
            extraMeta: { type: "array", items: { type: "string" } },
          },
        },
        Artifact: {
          type: "object",
          required: ["kind", "id", "blame"],
          properties: {
            kind: { type: "string", enum: ["mark", "xref", "note", "read"] },
            id: { type: "string" },
            ref: { type: "string", example: "ROM.8.28" },
            style: { type: "string", enum: ["gold", "blue", "green", "pink", "purple", "orange", "underline"] },
            quote: { type: ["string", "null"] },
            tr: { type: ["string", "null"] },
            tags: { type: "array", items: { type: "string" } },
            from: { type: "string" },
            to: { type: "string" },
            bidirectional: { type: "boolean" },
            rel: { type: "string", enum: ["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"] },
            text: { type: "string" },
            date: { type: "string" },
            plan: { type: ["string", "null"] },
            blame: { $ref: "#/components/schemas/Blame" },
          },
        },
        Chain: {
          type: "object",
          required: ["name", "refs", "rel", "blame"],
          properties: {
            name: { type: "string" },
            refs: { type: "array", items: { type: "string" } },
            rel: { type: "string" },
            blame: { $ref: "#/components/schemas/Blame" },
          },
        },
        Rule: {
          type: "object",
          required: ["name", "whereExpr", "applyTags", "blame"],
          properties: {
            name: { type: "string" },
            whereExpr: { type: "string" },
            style: { type: ["string", "null"] },
            tags: { type: "array", items: { type: "string" } },
            applyTags: { type: "array", items: { type: "string" } },
            blame: { $ref: "#/components/schemas/Blame" },
          },
        },
        Diagnostic: {
          type: "object",
          required: ["line", "severity", "code", "message"],
          properties: {
            line: { type: "integer" },
            severity: { type: "string", enum: ["error", "warning"] },
            code: { type: "string", example: "E001" },
            message: { type: "string" },
          },
        },
        ParsedDocument: {
          type: "object",
          required: ["rev", "header", "artifacts", "chains", "rules", "diagnostics"],
          properties: {
            rev: { type: "integer" },
            header: {
              type: "object",
              properties: {
                title: { type: ["string", "null"] },
                v11n: { type: "string", default: "eng" },
                by: { type: ["string", "null"] },
                date: { type: ["string", "null"] },
              },
            },
            artifacts: { type: "array", items: { $ref: "#/components/schemas/Artifact" } },
            chains: { type: "array", items: { $ref: "#/components/schemas/Chain" } },
            rules: { type: "array", items: { $ref: "#/components/schemas/Rule" } },
            diagnostics: { type: "array", items: { $ref: "#/components/schemas/Diagnostic" } },
          },
        },
        QueryResult: {
          type: "object",
          required: ["ok"],
          properties: {
            ok: { type: "boolean" },
            count: { type: "integer" },
            items: { type: "array", items: { $ref: "#/components/schemas/Artifact" } },
            error: { type: "string" },
          },
        },
        PatchOpsRequest: {
          type: "object",
          required: ["ops"],
          properties: {
            ops: {
              type: "array",
              minItems: 1,
              items: { $ref: "#/components/schemas/StructuredLeafOp" },
            },
          },
        },
        OAuthTokenRequest: {
          oneOf: [
            {
              type: "object",
              title: "AuthorizationCodeGrant",
              required: ["grant_type", "code", "redirect_uri", "client_id", "code_verifier"],
              properties: {
                grant_type: { type: "string", const: "authorization_code" },
                code: { type: "string" },
                redirect_uri: { type: "string", format: "uri" },
                client_id: { type: "string" },
                code_verifier: { type: "string", minLength: 43, maxLength: 128 },
              },
            },
            {
              type: "object",
              title: "RefreshTokenGrant",
              required: ["grant_type", "refresh_token", "client_id"],
              properties: {
                grant_type: { type: "string", const: "refresh_token" },
                refresh_token: { type: "string", example: "svr2.<userId>.<secret>" },
                client_id: { type: "string" },
              },
            },
          ],
        },
        OAuthTokenResponse: {
          type: "object",
          required: ["access_token", "refresh_token", "token_type", "expires_in", "scope", "user"],
          properties: {
            access_token: { type: "string", example: "sv2.<userId>.<secret>" },
            refresh_token: { type: "string", example: "svr2.<userId>.<secret>" },
            token_type: { type: "string", const: "Bearer" },
            expires_in: { type: "integer", example: 7776000 },
            scope: { type: "string", example: "leaf:write" },
            user: {
              type: "object",
              required: ["id", "name"],
              properties: {
                id: { type: "string" },
                name: { type: "string" },
              },
            },
          },
        },
        StructuredLeafOp: {
          description:
            "Line-preserving structured mutation applied server-side by Interleaf's Rust core. Only verified human artifacts are updated/removed; `#` comments, block order, and `proposed`/`via`/`ai:*`/`source:*` items are preserved. Requires `leaf:write` (or matching granular scope noted on each variant; `library.rename` requires owner `*` scope).",
          discriminator: {
            propertyName: "op",
          },
          oneOf: [
            {
              type: "object",
              title: "mark.set",
              description: "Create or update a verified human highlight. Scope: `leaf:write` or `highlights:write`. Provide `ref` or `refs`.",
              required: ["op"],
              properties: {
                op: { type: "string", const: "mark.set" },
                ref: { type: "string", description: "Single canonical or human Scripture reference." },
                refs: { type: "array", minItems: 1, items: { type: "string" }, description: "One or more Scripture references." },
                style: { type: "string", default: "gold", description: "Highlight style (`gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`, `yellow`->`gold`, or custom `c-<slug>`)." },
                quote: { type: ["string", "null"], description: "Optional exact phrase quote for a sub-verse highlight." },
                tr: { type: ["string", "null"], description: "Optional translation code (e.g. `BSB`, `ESV`)." },
                tags: { type: "array", items: { type: "string" }, description: "Explicit `#tags`; omit to preserve existing tags on update." },
                date: { type: ["string", "null"], format: "date" },
              },
            },
            {
              type: "object",
              title: "mark.remove",
              description: "Remove verified human highlights covering `ref`/`refs` (splitting range marks around removed verses). Scope: `leaf:write` or `highlights:write`.",
              required: ["op"],
              properties: {
                op: { type: "string", const: "mark.remove" },
                ref: { type: "string" },
                refs: { type: "array", minItems: 1, items: { type: "string" } },
              },
            },
            {
              type: "object",
              title: "note.set",
              description: "Create or replace the verified human margin note at `ref` (empty text removes the note). Scope: `leaf:write` or `notes:write`.",
              required: ["op", "ref"],
              properties: {
                op: { type: "string", const: "note.set" },
                ref: { type: "string", description: "Canonical or human Scripture reference." },
                text: { type: "string", description: "Plain multi-line note body (alternative to `lines`)." },
                lines: {
                  type: "array",
                  description: "Structured outline lines (alternative to `text`).",
                  items: {
                    type: "object",
                    required: ["text"],
                    properties: {
                      text: { type: "string" },
                      depth: { type: "integer", minimum: 0, maximum: 8 },
                      bullet: { type: "boolean" },
                    },
                  },
                },
                tags: { type: "array", items: { type: "string" }, description: "Explicit `#tags`; omit to preserve existing tags on update." },
                date: { type: ["string", "null"], format: "date" },
              },
            },
            {
              type: "object",
              title: "note.remove",
              description: "Remove verified human notes anchored to `ref`. Scope: `leaf:write` or `notes:write`.",
              required: ["op", "ref"],
              properties: {
                op: { type: "string", const: "note.remove" },
                ref: { type: "string" },
              },
            },
            {
              type: "object",
              title: "read.set",
              description: "Record (`done: true`, default) or remove (`done: false`) completed reading touches for `ref`/`refs`. Scope: `leaf:write` or `schedules:write`.",
              required: ["op"],
              properties: {
                op: { type: "string", const: "read.set" },
                ref: { type: "string" },
                refs: { type: "array", minItems: 1, items: { type: "string" } },
                date: { type: "string", format: "date", description: "ISO completion date (`YYYY-MM-DD`; defaults to today UTC)." },
                plan: { type: ["string", "null"] },
                tr: { type: ["string", "null"] },
                done: { type: "boolean", default: true },
              },
            },
            {
              type: "object",
              title: "read.clearPlan",
              description: "Remove all verified human `read` entries tagged with `plan`. Scope: `leaf:write` or `schedules:write`.",
              required: ["op", "plan"],
              properties: {
                op: { type: "string", const: "read.clearPlan" },
                plan: { type: "string", minLength: 1 },
              },
            },
            {
              type: "object",
              title: "xref.add",
              description: "Add a cross-reference from `from` to `to` (idempotent). Scope: `leaf:write` or `notes:write`.",
              required: ["op", "from", "to"],
              properties: {
                op: { type: "string", const: "xref.add" },
                from: { type: "string" },
                to: { type: "string" },
                bidirectional: { type: "boolean", default: false },
                rel: { type: "string", enum: ["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"], default: "see" },
              },
            },
            {
              type: "object",
              title: "xref.remove",
              description: "Remove verified human cross-references matching `from` -> `to`. Scope: `leaf:write` or `notes:write`.",
              required: ["op", "from", "to"],
              properties: {
                op: { type: "string", const: "xref.remove" },
                from: { type: "string" },
                to: { type: "string" },
              },
            },
            {
              type: "object",
              title: "library.rename",
              description: "Update the top-level `.leaf` `title` header. Scope: owner (`*`) only.",
              required: ["op", "name"],
              properties: {
                op: { type: "string", const: "library.rename" },
                name: { type: "string", minLength: 1, maxLength: 80 },
              },
            },
          ],
        },
        StaleEtagResponse: {
          type: "object",
          required: ["ok", "code", "error", "rev"],
          properties: {
            ok: { type: "boolean", const: false },
            code: { type: "string", const: "STALE_ETAG" },
            error: { type: "string" },
            rev: { type: "integer" },
          },
        },
        ShrinkGuardResponse: {
          type: "object",
          required: ["ok", "code", "error", "previousCount", "incomingCount", "droppedCount", "rev"],
          properties: {
            ok: { type: "boolean", const: false },
            code: { type: "string", const: "SHRINK_GUARD" },
            error: { type: "string" },
            previousCount: { type: "integer" },
            incomingCount: { type: "integer" },
            droppedCount: { type: "integer" },
            rev: { type: "integer" },
          },
        },
        PatchResponse: {
          type: "object",
          required: ["ok", "rev", "changed", "added", "strategy"],
          properties: {
            ok: { type: "boolean" },
            rev: { type: "integer" },
            changed: { type: "boolean" },
            duplicate: { type: "boolean" },
            added: { type: "integer" },
            applied: { type: "integer" },
            strategy: { type: "string" },
          },
        },
        PutResponse: {
          type: "object",
          required: ["ok", "rev", "changed", "merged", "strategy"],
          properties: {
            ok: { type: "boolean" },
            rev: { type: "integer" },
            changed: { type: "boolean" },
            duplicate: { type: "boolean" },
            merged: { type: "boolean" },
            strategy: { type: "string" },
            source: {
              type: "string",
              description: "Included whenever `merged` is true so callers stay synced with the authoritative merged .leaf text.",
            },
          },
        },
        ErrorResponse: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            error: { type: "string" },
            detail: { type: "string" },
            diagnostics: { type: "array", items: { $ref: "#/components/schemas/Diagnostic" } },
          },
        },
      },
    },
  };
}
