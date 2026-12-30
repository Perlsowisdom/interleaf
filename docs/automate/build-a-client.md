---
title: "Build a Client"
seoTitle: "Build a .leaf Bible Study Client — Rust, WASM, Python, Swift, Kotlin, Go & Blood SDKs"
description: "Implement .leaf plain-text Bible study support using single-source interleaf-core SDKs across Rust, JS/WASM, Python, SwiftPM, Android AAR, Go, Blood, Git, or /v1/leaf."
section: "Automate"
order: 15.5
---

# Build a Client

`.leaf` Part I (`by`/`via`/`verified`, `@REF`, `mark`, `xref`, `note:`, `read`, `chain`) is **`v1.0-rc1`**—a plain-text, local-first format with zero server requirement. Machine-readable contracts for agents and implementers: [`/SPEC.md`](/SPEC.md) · [`/vectors/v0.1.json`](/vectors/v0.1.json) · [`/openapi.json`](/openapi.json) · [`/interleaf-core.d.ts`](/interleaf-core.d.ts). Need a drop-in web reader only? Use [`<interleaf-passage>`](/docs/automate/embed).

| Path | Engine Needed | Sync & Conflict Model |
| --- | --- | --- |
| **1. Offline / Local Files** | `interleaf` (`WASM` / Rust / C-FFI / Go; plus pure-Blood for Part I read/validate/format) | Read → `applyMutation` → `format()` → atomic write; `mergeForSync` on external disk edits |
| **2. `.leaf` Git Repo** | Path 1 + Git / `.bundle` | `format()` before commit; `mergeForSync(ours, theirs, base)` on Git conflicts |
| **3A. Optional Reference Sync API (Thin)** | None (HTTP JSON + WebSocket) | `GET` JSON AST + `PATCH /v1/leaf` JSON `ops` + `interleaf-poke-v1` WS |
| **3B. Optional Reference Sync API (Full)** | `interleaf` (`WASM` / Rust / C-FFI / Go) | Optimistic `PUT /v1/leaf` (`If-Match`) + server 3-way merge + `412` local `mergeForSync` |

## 1. Offline / Local `.leaf` Files

Never hand-roll 85-book `v11n: eng` tables, reference parsers, or line mutators—embed the single-source engine:

| Runtime | Binding |
| --- | --- |
| **JS / TS** | `npm i interleaf` (`loadInterleaf()`, or sync `createInterleafSync(wasm)` with `interleaf/wasm`) |
| **Python** | `pip install interleaf-core` (zero-dep universal `ctypes` wheels for macOS / Linux / Windows; or `.whl` on GitHub Releases) |
| **Swift / Apple** | SwiftPM `.package(url: "https://github.com/dpshde/interleaf", from: "...")` (`InterleafCore` XCFramework — iOS + macOS, no Cargo needed) |
| **Android / Kotlin** | `bible.interleaf:interleaf-android` on Maven Central (or `.aar` on GitHub Releases; 16 KB-aligned `arm64-v8a`/`armeabi-v7a`/`x86_64`) |
| **Go** | `github.com/dpshde/interleaf/cli/leaf` (`wazero`, `CGO_ENABLED=0`) |
| **Blood** | `blood pkg add github:dpshde/leaf-blood@<tag> --name interleaf` *(or `github:dpshde/interleaf@<tag> --path packages/blood --name interleaf`)* — pure-Blood `caps: []`, `0 std.Unsafe` Part I (`v1.0-rc1`) library (native + `wasm32`) |
| **Rust / C** | `interleaf-core` (Part I core `std`-only by default; `features = ["full"]` adds queries, mutators, and zero-dep `urim-search`) + `interleaf-import`, or `crates/interleaf-ffi` (`include/interleaf_ffi.h`) |

All native packages (Python, SwiftPM, Android AAR) call the exact same C-ABI (`crates/interleaf-ffi`) with zero runtime dependencies and identical 85-book `v11n: eng`, formatting, 3-way merge, and offline draft conversion semantics:

```python
import interleaf_core as interleaf

next_src = interleaf.format(interleaf.apply_mutation({
    "op": "applyGuiMark", "source": base, "ref": "ROM.8.1", "style": "gold", "actor": "human:dylan",
}))
merged = interleaf.merge_for_sync(next_src, disk, base)["merged"]
```

```swift
import InterleafCore

let next = InterleafCore.formatDocument(InterleafCore.applyMutation([
    "op": "applyGuiMark", "source": base, "ref": "ROM.8.1", "style": "gold", "actor": "human:dylan",
]))
let merged = InterleafCore.mergeForSync(local: next, remote: disk, base: base).merged
```

```kotlin
import bible.interleaf.InterleafCore
import org.json.JSONObject

val next = InterleafCore.formatDocument(InterleafCore.applyMutation(
    JSONObject().put("op", "applyGuiMark").put("source", base).put("ref", "ROM.8.1").put("style", "gold").put("actor", "human:dylan")
))
val merged = InterleafCore.mergeForSync(local = next, remote = disk, base = base).merged
```

```js
import fs from "node:fs";
import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();
const base = fs.readFileSync("study.leaf", "utf8");

const mutated = leaf.applyMutation({
  op: "applyGuiPhraseMark",
  source: base,
  ref: "ROM.8.1",
  style: "gold",
  phrase: "no condemnation",
  tr: "BSB",
});
const next = leaf.format(mutated);

// 3-way merge if modified externally on disk, then atomic rename
const disk = fs.readFileSync("study.leaf", "utf8");
const out = disk === base ? next : leaf.format(leaf.mergeForSync(next, disk, base).merged);
fs.writeFileSync("study.leaf.tmp", out, "utf8");
fs.renameSync("study.leaf.tmp", "study.leaf");
```

```blood
namespace my_app

pub fn example(src: str) {
    let canonical = interleaf.parse_ref("Romans 8:28-30")
    let formatted = interleaf.format_document(src)
    let ok = interleaf.validate_proposal("by ai:claude-sonnet-4\n@ROM.8.1\n  mark blue #study\n").ok
    let _ = (canonical, formatted, ok)
}
```

Mount read-only overlays in memory with `leaf.mergeDocuments([{ name: "study.leaf", source: base }, { name: "tsk.leaf", source: tsk }])` (or collapse them into one deduplicated `.leaf` string with `leaf.combine(...)`).

### Ready-Made Commentaries & Cross-References

Start with 49 validated `.leaf` packs (`325,305` notes, `406,610` xrefs, `8,526` chains — Matthew Henry, Calvin, Spurgeon's *Treasury of David*, Wesley, Aquinas *Catena Aurea*, Geneva 1599, Tyndale, unfoldingWord, historic creeds, and 66-book TSK) instead of cleaning legacy SWORD dumps:

- **Live Brotli-11 catalog:** `https://interleaf.bible/library/catalog.json` (CORS `*`, per-book shards + full works)
- **GitHub & Release tarballs (includes 41-pack Public Domain / CC0 subset):** [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library)
- **Hugging Face Parquet (`notes` / `xrefs` / `chains`):** [`dpshade22/open-bible-commentaries`](https://huggingface.co/datasets/dpshade22/open-bible-commentaries)
- **Minimal web template (~200 LOC, zero API keys):** [`dpshde/bible-app-starter`](https://github.com/dpshde/bible-app-starter)

For scoped chapter/book editors, use `leaf.formatScoped(fullSource, sliceText, "canonical")` + `leaf.applyMutation({ op: "spliceScopedScript", ... })` so formatting never disturbs blocks outside the active view. For offline `::: ... :::` draft grounding with full `urim-search` (`v10-Det`) paraphrase matching, load a verse corpus plus [`/pack/search-pack.json`](/pack/search-pack.json) once:

```js
leaf.loadCorpus(verses);
leaf.loadSearchPack(await fetch("https://interleaf.bible/pack/search-pack.json").then((r) => r.arrayBuffer()));
const conv = leaf.convertDraftBlocks(sliceText, { today: "2026-12-21", headerSource: fullSource });
```

## 2. Optional Reference Sync API (`/v1/leaf`)

`.leaf` files require no server—sync via local files, iCloud/Dropbox, or Git freely. If you also want hosted cross-device live sync, Interleaf ships an optional reference `/v1/leaf` HTTP/WS API (`https://account.route.bible`, `CORS: *`, self-hostable via `worker/`, full schema in [`/openapi.json`](/openapi.json)).

### Choose the Right Scope

| Scope | Who It's For | Allowed Writes |
| --- | --- | --- |
| **`leaf:read`** (`Read`) | Viewers, search, dashboards, backups | None (read, query, export, live WS pokes only) |
| **`leaf:propose`** (`Propose`) | **AI agents, MCP, automated importers** | Append-only `PATCH /v1/leaf` (`Content-Type: text/plain`) with `by ai:<id>`, `tool:<id>`, or `source:<id>`. Rejects `by human:*`, `verified`, and JSON `ops` (`403`). Items land in the user's **Verify** queue and can never edit or delete existing human notes. |
| **`leaf:write`** (`Full`) | **Human editors & Bible apps** (Obsidian, CLI, custom note apps) | Full read, edit, and delete as the user's verified human actor via JSON `PATCH /v1/leaf` (`ops`), `text/plain` `PATCH`, or `PUT /v1/leaf` (`If-Match`). Granular `{highlights,notes,schedules}:write` scopes also work for matching JSON `ops`. |

### Auth (Both Issue `Authorization: Bearer sv2.*`)

- **User API Key (zero OAuth code):** Ask the user for a scoped `sv2.*` key created in Interleaf (**Sync → Connect → Apps & Keys**), [`route.bible/account`](https://route.bible/account) (**Connected apps**), or `interleaf token create <app> --scope write|propose|read`. See the ~190-line zero-dependency reference client [`examples/flat-list.html`](https://github.com/dpshde/interleaf/blob/main/examples/flat-list.html).
- **Zero-Registration OAuth 2.1 + PKCE:** 1-click sign-in via `/.well-known/oauth-authorization-server` using an HTTPS `client_id` (`https://your-app.com`), `127.0.0.1` loopback, or stateless `POST /oauth/register`.

### Endpoints

| Endpoint | Contract |
| --- | --- |
| `GET /auth/me` | Returns `{ user: { id, email, name }, scopes: [...] }` so clients can detect `leaf:read` vs `leaf:propose` vs `leaf:write` up front. |
| `GET` / `HEAD /v1/leaf` | Negotiates `Accept`: `text/plain` (canonical `.leaf`), `application/json` (`{ rev, header, artifacts: [{ kind, id, ref, style, text, tags, from, to, rel, date, blame }], chains, rules, diagnostics }`), or `text/markdown`. Returns quoted `ETag: "<rev>"` (`Access-Control-Expose-Headers: ETag`); send `If-None-Match` for `304`, or `?q=<query>` for filtered JSON. |
| `PATCH /v1/leaf` | **`leaf:write` (`application/json`):** `{ ops: [...] }` supporting `mark.set`, `mark.remove`, `note.set`, `note.remove`, `read.set`, `read.clearPlan`, `xref.add`, `xref.remove`, `library.rename` (optional `If-Match` → `412` on stale rev). **`leaf:propose` / `leaf:write` (`text/plain`):** additive union merge (`Idempotency-Key` supported on both). |
| `PUT /v1/leaf` | Full `.leaf` commit (`leaf:write`) requiring `If-Match: "<rev>"` (`428` if missing). Server 3-way merges or returns `412` with current `.leaf` + `ETag` (and `409` shrink guard on large drops unless `X-Leaf-Allow-Shrink: true`). |
| `GET /v1/leaf` *(WS)* | Optional live pokes: subprotocol `interleaf-poke-v1` (+ `token.<sv2>` in browsers) streams `{"rev": N}`; refetch via `GET /v1/leaf` with `If-None-Match` when `N` advances, and stop reconnecting on close code `4001`. |

```js
const API = "https://account.route.bible/v1/leaf";
let etag = null;

// 1. Read JSON AST (zero WASM; ETag is quoted, pass verbatim to If-None-Match / If-Match)
const res = await fetch(API, {
  headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(etag ? { "If-None-Match": etag } : {}) },
});
if (res.status === 200) { etag = res.headers.get("ETag"); const { rev, artifacts } = await res.json(); }

// 2A. Propose with a `leaf:propose` key (AI / agents / bots -> text/plain, non-human `by`)
await fetch(API, {
  method: "PATCH",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain; charset=utf-8", "Idempotency-Key": crypto.randomUUID() },
  body: "by ai:my-agent\n\n@ROM.8.1\n  note: Forensic acquittal in Christ. #justification\n",
});

// 2B. Direct human edit with a `leaf:write` key (editors / Bible apps -> JSON ops + If-Match)
const writeRes = await fetch(API, {
  method: "PATCH",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...(etag ? { "If-Match": etag } : {}) },
  body: JSON.stringify({ ops: [{ op: "note.set", ref: "ROM.8.1", text: "Forensic acquittal." }] }),
});
if (writeRes.status === 412) { /* stale ETag — refetch via GET /v1/leaf before retrying */ }

// 3. Live updates: refetch on rev pokes; stop on 4001 (revoked/expired)
const ws = new WebSocket("wss://account.route.bible/v1/leaf", ["interleaf-poke-v1", `token.${token}`]);
ws.onmessage = (e) => { const { rev } = JSON.parse(e.data); if (`"${rev}"` !== etag) { /* GET /v1/leaf */ } };
```

For full offline-first `PUT`: track `(baseSource, baseEtag, localSource)`; on `412`, merge via `leaf.mergeForSync(localSource, remote.source, baseSource).merged` and retry `PUT` once. Full request/response schemas live in [`/openapi.json`](/openapi.json).

## 3. `.leaf` Git Repositories

1. Run `leaf.format(src)` before commit (optional `leaf.order(src, "canonical")` for stable cross-device diffs).
2. Keep one `study.leaf` organized with `#tags` (compatible with `git clone interleaf-study.bundle`).
3. On Git merge conflict, resolve `:2:study.leaf`, `:3:study.leaf`, `:1:study.leaf` via `leaf.mergeForSync(ours, theirs, base).merged`—never leave `<<<<<<<` markers.

## Invariants & Getting Listed

- Pass [`/vectors/v0.1.json`](/vectors/v0.1.json), confirm `0` `E001`–`E019` errors before save, and preserve `#` comments, block order, unknown `[meta]` (`W004`), and unverified `ai:*`/`via` items.
- Never emit top-level `translation`/`status`, never forge `verified human:*`, and render human authors by name (`dylan`, not `human:dylan`).
- Shipping a Bible reader, note app, or plugin that reads or writes `.leaf`? Open a PR or issue on [github.com/dpshde/interleaf](https://github.com/dpshde/interleaf) to be listed as a supported `.leaf` client on `interleaf.bible`.
