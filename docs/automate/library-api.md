---
title: "Open Library & QL API"
seoTitle: "Interleaf Open Library, Strong's Lexicon, Interlinear & QL API — Zero-Auth HTTP & MCP"
description: "Query 49 open-licensed Bible commentaries, Church Fathers, creeds, TSK cross-references, 31,086 BSB/KJV+Strong's verses, and 13,282 Greek/Hebrew lexicon entries via zero-auth REST, Interleaf QL, or /mcp/public."
section: "For Bible Apps"
order: 6
---

# Open Library & QL API

Keyless, edge-cached HTTP and MCP access to the 49-pack [Open `.leaf` Library](https://github.com/dpshde/interleaf-library) (325k margin notes, 406k cross-references, 8.5k chains), 31,086 BSB/KJV verses with Strong's alignment, and 13,282 Greek/Hebrew OpenScriptures lexicon entries — evaluated by the same single-source Rust WASM engine as the CLI and SDKs. Try queries live with shareable links in the **[Interleaf QL Workbench](/ql)** (alias [`/query`](/query)); full schema at [`/openapi.json`](/openapi.json).

## Endpoints

| Endpoint | Purpose | Cache / Limit |
| --- | --- | --- |
| `GET /v1/library/catalog` | List/filter all 49 packs (`?category=`, `?q=`), licenses, and bounds | `1h` edge · `60/min` |
| `GET /v1/library/passage/{ref}` | Merged notes, xrefs & chains for any OSIS or human ref (`?packs=`, `?format=json\|leaf`) | `24h` edge · `60/min` |
| `GET /v1/library/query` | Full Interleaf QL over BSB+Strong's, chapter shards, global chains/xrefs, or packs | `1h` edge · `60/min` |
| `POST /v1/library/query` | Full QL merging library packs with caller inline `.leaf` (`leaf <= 64 KB`, `packs: []` for inline-only) | uncached · `20/min` |
| `GET /v1/library/lexicon` | Search all 13,282 Greek & Hebrew Strong's entries (`?q=`, `?lang=greek\|hebrew`, `?limit=1..100`) | `24h` edge · `60/min` |
| `GET /v1/library/lexicon/{code}` | Look up one Greek (`G1`–`G5624`) or Hebrew (`H1`–`H8674`) Strong's entry, occurrences & sample refs | `24h` edge · `60/min` |
| `GET /v1/library/interlinear/{ref}` | CC0 BSB + KJV text with word-level aligned Greek/Hebrew Strong's tokens (up to 176 verses; also `?ref=`) | `24h` edge · `60/min` |
| `POST /mcp/public` | Zero-auth read-only Streamable HTTP MCP (`library_catalog`, `library_passage`, `library_query`, `lexicon_lookup`, `interlinear_passage`, `leaf_validate`) | uncached · `20/min` |
| `GET /library/chapters/{BOOK}.{CH}.leaf` | Direct static R2 download of any pre-merged chapter shard (1,338 chapters, served gzip/br-compressed) | `24h` edge · static |

`/v1/library/lexicon` and `/v1/library/interlinear` are also mirrored at `https://route.bible/api/v1/lexicon` and `https://route.bible/api/v1/interlinear`.

## SQL for Scripture + Study (QL Recipes)

Every query uses the canonical [Query Language](/docs/query/queries) (`E016` rejects unknown fields or out-of-bounds refs):

```bash
# 1. Greek/Hebrew Strong's verse search across the BSB/KJV corpus
curl -sS --get --data-urlencode 'q=verses where ref in ROM.8 and strongs = G4151' \
  "https://interleaf.bible/v1/library/query"

# 2. Whole-Bible Hebrew lexical distribution grouped by book
curl -sS --get --data-urlencode 'q=verses where strongs = H2617 and testament = OT group by book' \
  "https://interleaf.bible/v1/library/query"

# 3. Join 49 commentary packs with Greek Strong's G4151 (pneuma)
curl -sS --get --data-urlencode 'q=notes where ref in ROM.8 and strongs = G4151 group by by' \
  "https://interleaf.bible/v1/library/query"

# 4. Multi-century passage study grouped by historic voice (or ?format=leaf)
curl -sS --get --data-urlencode 'q=notes where ref in ROM.8 and text contains "adoption" group by by' \
  "https://interleaf.bible/v1/library/query"

# 5. Whole-Bible OT-in-NT fulfillments & topical/confessional chains (no packs= needed)
curl -sS --get --data-urlencode 'q=xrefs where NT -> OT and rel = fulfills limit 50' \
  "https://interleaf.bible/v1/library/query"
curl -sS --get --data-urlencode 'q=chains where links in ISA.53 limit 25' \
  "https://interleaf.bible/v1/library/query"

# 6. Whole-Bible author search (auto-resolves matching packs from by = source:*)
curl -sS --get --data-urlencode 'q=notes where by = source:augustine* and text contains "grace" limit 25' \
  "https://interleaf.bible/v1/library/query"
```

Overlay a reader's own `.leaf` snippet alongside historical packs in one `POST`:

```bash
curl -sS -X POST "https://interleaf.bible/v1/library/query" \
  -H "Content-Type: application/json" \
  -d '{"query":"notes where ref in ROM.8 and text contains \"adoption\" group by by","packs":["john-calvin","westminster_confession_of_faith"],"leaf":"v11n eng\nby human:reader\n@ROM.8.15\n  note: #adoption\n    Personal note.\n"}'
```

## Zero-Auth Public MCP (`/mcp/public`)

Connect any MCP client with zero account or API key to test all 6 read-only tools immediately (use [`/mcp`](/docs/automate/agents) with OAuth 2.1 for personal read/write vaults):

```json
{
  "mcpServers": {
    "interleaf-library": {
      "url": "https://interleaf.bible/mcp/public"
    }
  }
}
```

## Interop Recipe (HelloAO / YouVersion Text + Interleaf QL + `.leaf`)

Keep any Bible text provider and attach Interleaf's interlinear, 49-pack commentary QL, and portable `.leaf` notes using matching USFM coordinates (`ROM.8.28`):

```ts
const [text, interlinear, study] = await Promise.all([
  fetch("https://bible.helloao.org/api/BSB/ROM/8.json").then((r) => r.json()),
  fetch("https://interleaf.bible/v1/library/interlinear/ROM.8.28").then((r) => r.json()),
  fetch("https://interleaf.bible/v1/library/query?q=" + encodeURIComponent('notes where ref in ROM.8.28 group by by')).then((r) => r.json()),
]);
```

## Browser CORS & Response Envelopes

- **CORS:** Every `/v1/library/*` endpoint returns `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, Accept, X-Interleaf-Source`, and `Access-Control-Max-Age: 86400` so browser apps can call the API directly with zero proxy.
- **Success formats:** Query and passage routes return JSON (`{ ok: true, target, total, totalBeforeLimit, count, items, query, groups?, meta }`) by default, or canonical lossless `.leaf` (`Content-Type: text/plain; charset=utf-8`, `Vary: Accept`) when `?format=leaf` or `Accept: text/plain` is sent.
- **Error envelope:** All `400`, `404`, `413`, `422`, `429`, and `503` responses return JSON `{ ok: false, error, hint?, limits?, parquetUrl?, retryAfter? }` (with `Retry-After` and `X-RateLimit-Limit` headers on `429`). Full JSON schemas are published in [`/openapi.json`](/openapi.json).

## Guardrails & Bulk Access

- **Bounds:** `512`-char query · `64 KB` inline `.leaf` (`96 KB` POST body) · up to `24` pack IDs in chapter-scoped queries · up to `12` chapters or `12` pack files (`8 MB` raw) per query · `500` artifacts max per response · `60/min` GET / `20/min` POST per IP.
- **Bulk & full-Bible access:** For repeated or whole-chapter ingestion, fetch static R2 shards directly (`GET /library/chapters/{BOOK}.{CH}.leaf`, zero Worker QL compute). Queries without a chapter scope, `verses`/`chapters`/`chains`/typed `xrefs` target, `by = source:*` actor, or explicit `packs` return `422` cleanly; for unbounded 260 MB full-corpus analytics, pull the Parquet mirror at [`dpshade22/open-bible-commentaries`](https://huggingface.co/datasets/dpshade22/open-bible-commentaries) or static tarballs from [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library).
