---
title: "Live Sync (Preview)"
seoTitle: "Interleaf Live Sync Preview | OAuth 2.1 & API Keys for Cross-App .leaf Sync"
description: "Upcoming public live sync for Bible apps: read, write, and stream a user's .leaf study file across apps over /v1/leaf using OAuth 2.1 + PKCE or scoped user API keys."
section: "For Bible Apps"
order: 4
---

# Live Sync (OAuth & API Keys — Preview)

> **Preview:** Offline file-based `.leaf` import and export ([Add `.leaf` to Your App](/docs/automate/build-a-client)) is the recommended integration to ship today. Public third-party app sync over `/v1/leaf` via OAuth 2.1 and scoped user API keys is currently in preview while we finalize app onboarding, developer tooling, and quotas. Supporting `.leaf` import/export today prepares your app for live sync with zero data-model rewrite.

## Why `.leaf` Files First, Live Sync Second

Live sync transmits the exact same canonical `.leaf` file you already import and export—no proprietary database schema to mirror:

1. **Today (Stage 1):** Users import/export `.leaf` files locally (Files, iCloud, AirDrop, Git) using `interleaf-core`.
2. **Next (Stage 2):** Users connect your Bible app with one-click **OAuth 2.1 + PKCE** or a **scoped API key**, and their highlights, margin notes, cross-references, and reading logs sync live across every connected app over `/v1/leaf`.

## Choose the Right Scope

| Scope | Who It's For & Allowed Writes |
| --- | --- |
| **`leaf:read`** (`Read`) | **Viewers, search, dashboards, backups:** Read, query, export, and live WS pokes only (no writes). |
| **`leaf:propose`** (`Propose`) | **AI agents, MCP, automated importers:** Append-only `PATCH /v1/leaf` (`Content-Type: text/plain`) with `by ai:<id>`, `tool:<id>`, or `source:<id>`. Rejects `by human:*`, `verified`, and JSON `ops` (`403`); items land in the user's **Verify** queue and can never edit or delete existing human notes. |
| **`leaf:write`** (`Full`) | **Human editors & Bible apps:** Full read, edit, and delete as the user's verified human actor via JSON `PATCH /v1/leaf` (`ops`), `text/plain` `PATCH`, or `PUT /v1/leaf` (`If-Match`). Granular `highlights:write`, `notes:write`, and `schedules:write` scopes also work for matching JSON `ops`. |

## Authentication Paths (Preview Protocol)

Both flows issue the same `Authorization: Bearer sv2.*` token (`CORS: *`) against **`https://account.route.bible`** (or **`https://interleaf.bible`**, or your self-hosted origin), with user-controlled scope selection and instant revocation (`GET`/`POST`/`PATCH`/`DELETE /api/me/grants`):

| Auth Method | How It Works |
| --- | --- |
| **OAuth 2.1 + PKCE (`S256`)** | 1-click sign-in via `/.well-known/oauth-authorization-server` (`/oauth/authorize`, `/oauth/token`, `/oauth/revoke`). Third-party HTTPS apps use a URL `client_id` whose **exact origin matches `redirect_uri`** (Universal/App Links for mobile; custom schemes like `myapp://` are rejected). Local/CLI apps may use `http://127.0.0.1` / `localhost` loopback or stateless `POST /oauth/register`. `state` is required; `refresh_token` rotates on each use and requires `client_id`. |
| **Scoped User API Keys (`sv2.*`)** | Zero-OAuth path for personal tools, plugins, and prototypes. Users mint a named key in Interleaf (**Sync → Connect → Apps & Keys**), [`route.bible/account`](https://route.bible/account) (**Connected apps**), or `interleaf token create <app> --scope write\|propose\|read` (see ~190-line [`examples/flat-list.html`](https://github.com/dpshde/interleaf/blob/main/examples/flat-list.html)). |

## Single-Resource Sync Surface (`/v1/leaf`)

Full machine-readable contract (including per-op `StructuredLeafOp` schemas, `/auth/me`, and OAuth endpoints): [`/openapi.json`](/openapi.json).

| Endpoint | Purpose |
| --- | --- |
| `GET /auth/me` | Returns `{ user: { id, email, name }, scopes: [...] }` so clients can detect `leaf:read` vs `leaf:propose` vs `leaf:write` up front |
| `GET` / `HEAD /v1/leaf` | Negotiates `Accept`: `text/plain` (canonical `.leaf`), `application/json` (AST: `{ rev, header, artifacts, chains, rules, diagnostics }`), or `text/markdown`; quoted `ETag: "<rev>"` (`Access-Control-Expose-Headers: ETag`), `If-None-Match` → `304`, or `?q=<query>` for filtered JSON |
| `PATCH /v1/leaf` | **`leaf:write` (`application/json`):** `{ ops: [...] }` (`mark.set`, `mark.remove`, `note.set`, `note.remove`, `read.set`, `read.clearPlan`, `xref.add`, `xref.remove`, `library.rename`; optional `If-Match` → `412` JSON `STALE_ETAG` or `text/plain` if requested). **`leaf:propose` / `leaf:write` (`text/plain`):** additive union merge (`Idempotency-Key` supported on both) |
| `PUT /v1/leaf` | Full `.leaf` commit (`leaf:write`) requiring `If-Match: "<rev>"` (`428` if omitted); fast-forwards or server 3-way merges (`200` returns updated `source` whenever `merged: true`), returns **`412` with `Content-Type: text/plain` raw `.leaf` body + `ETag`** if base rev fell out of the merge window, and **`409` `SHRINK_GUARD`** on drops `>= 20` entries & `>= 25%` unless `X-Leaf-Allow-Shrink: true` |
| `GET /v1/leaf` *(WS)* | Optional real-time change pokes: subprotocol `interleaf-poke-v1` (browsers add `token.<sv2>` subprotocol; native/CLI clients can pass `Authorization: Bearer <sv2>`). Sends initial `{"rev": N}` on connect, pushes `{"rev": N}` on `.leaf` changes, supports `"ping"` → `{"type":"pong","rev":N}` keepalives, and closes with `4001` when revoked/expired (stop reconnecting) |

## Two Client Sync Modes

- **Thin HTTP client (zero WASM required):** Read structured JSON via `GET /v1/leaf` (`Accept: application/json`), propose via `text/plain` (`leaf:propose`) or write granular JSON `ops` (`leaf:write` + `Idempotency-Key` + `If-Match`), and listen for `{"rev": N}` pokes on `interleaf-poke-v1`:

```js
const SYNC_ORIGIN = "https://account.route.bible"; // or "https://interleaf.bible" or your self-hosted origin
const API = `${SYNC_ORIGIN}/v1/leaf`;
let etag = null;

// 1. Read JSON AST (zero WASM; ETag is quoted, pass verbatim to If-None-Match / If-Match)
const res = await fetch(API, {
  headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(etag ? { "If-None-Match": etag } : {}) },
});
if (res.status === 200) {
  etag = res.headers.get("ETag");
  const { rev, artifacts } = await res.json();
}

// 2A. Propose with a `leaf:propose` key (AI / agents / bots -> text/plain, non-human `by`)
await fetch(API, {
  method: "PATCH",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain; charset=utf-8", "Idempotency-Key": crypto.randomUUID() },
  body: "by ai:my-agent\n\n@ROM.8.1\n  note: Forensic acquittal in Christ. #justification\n",
});

// 2B. Direct human edit with a `leaf:write` key (editors / Bible apps -> JSON ops + If-Match)
const writeRes = await fetch(API, {
  method: "PATCH",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "Idempotency-Key": crypto.randomUUID(),
    ...(etag ? { "If-Match": etag } : {}),
  },
  body: JSON.stringify({ ops: [{ op: "note.set", ref: "ROM.8.1", text: "Forensic acquittal." }] }),
});
if (writeRes.ok) etag = writeRes.headers.get("ETag");
if (writeRes.status === 412) { /* stale ETag — refetch via GET /v1/leaf before retrying */ }

// 3. Live updates: refetch on rev pokes; stop on 4001 (revoked/expired)
const ws = new WebSocket(`${SYNC_ORIGIN.replace(/^http/, "ws")}/v1/leaf`, ["interleaf-poke-v1", `token.${token}`]);
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (typeof msg.rev === "number" && `"${msg.rev}"` !== etag) { /* GET /v1/leaf */ }
};
```

- **Offline-first client (recommended for native Bible apps):** Keep `(baseSource, baseEtag, localSource)` locally and commit via `PUT /v1/leaf` (`Content-Type: text/plain`, `If-Match: baseEtag`). On `200` with `merged: true`, adopt the returned `source` and `ETag`. On `412`, the response body is **`text/plain`** (current remote `.leaf` source) with the new `ETag` header—merge locally via `mergeForSync(localSource, await res.text(), baseSource).merged` and retry `PUT` once with the new `ETag`. On `409` (`code: "SHRINK_GUARD"`), confirm with the user before retrying with `X-Leaf-Allow-Shrink: true`.

## Prototyping Today

Want to test live sync before public hosted onboarding opens? Deploy the MIT reference sync server (`worker/` + `UserLeafDO`) on your own Cloudflare account or locally via `workerd` ([Self-Hosting Sync](/docs/workflows/self-hosting)), or open an issue on [github.com/dpshde/interleaf](https://github.com/dpshde/interleaf) to join early Bible-app sync testing.
