# ADR 0022: Hybrid Edge-WASM & Single-Source Rust QL Container + Supply-Chain Pinning

- **Status:** Accepted
- **Date:** 2026-12-30
- **Follows:** [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0012](./0012-public-repo-config-boundary-and-supply-chain-hygiene.md), [ADR 0014](./0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md)
- **Scope:** `crates/interleaf-library-server/`, `containers/library-ql/Dockerfile`, `cli/Dockerfile.ssh`, `worker/library-api.ts`, `worker/blood-ql-do.ts`, `cloudflare.config.ts`, `scripts/library-contract.mjs`, `scripts/sync-ql-shards.mjs`, `scripts/verify-v11n.ts` (Section `5f-8`), `AGENTS.md`, `docs/automate/library-api.md`, `docs/workflows/self-hosting.md`, `.env.example`

## Context

The public Open Library & QL API (`/v1/library/query`, `/v1/library/passage/{ref}`, `/mcp/public`) exposes full Interleaf QL across 54 open-licensed commentary, Church Father, creed, and cross-reference packs (`299 MB` raw across `1,338` pre-merged chapter shards) joined with `31,086` BSB/KJV+Strong's verses and `13,282` lexicon entries.

Two earlier architectures proved inadequate:

1. **Stateless Cloudflare Worker + R2 / Static Assets only (`fc94722` → `7803f0f`):**
   - Moving BSB+Strong's, lexicon, interlinear, and a `38 KB` pre-filtered `global/xrefs-typed.leaf.gz` shard into Workers Static Assets cut `verses`, `chapters`, `lexicon`, `interlinear`, and global typed `xrefs` queries to `50–90 ms` with `0` R2 reads.
   - However, multi-chapter Strong's joins (`4–12` chapters) still spent `314–940 ms` fetching and decompressing multi-megabyte chapter shards on cold isolates, and Worker memory/CPU limits forced `HTTP 422` rejections on unscoped `strongs = G4309`, `>12` chapter spans, `>8 MB` raw payloads, and whole-Bible commentary scans.
2. **Duplicate Blood `0.0.28` Cloudflare Container prototype (`5b18eb1` → `13af056`, rejected):**
   - Running a persistent `1 GiB` `basic` Cloudflare Container proved sub-`150 ms` warm latency across the full 54-pack corpus and unlocked whole-Bible scans.
   - However, it violated [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md) and [ADR 0014](./0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md) by carrying `2,856 LOC` of duplicated `.leaf` parser and QL evaluator in `containers/blood-ql/` plus a `BLOOD_UNSUPPORTED_QUERY_RE` regex shim.
   - Empirically, it held `637 MiB` steady RSS (`62%` of the `1 GiB` ceiling), booted in `616 ms`, shipped a `1.0 MB` binary, and drifted semantically on edge cases (e.g., returning `HTTP 200` on invalid syntax like `notes where ===`).

Meanwhile, adding Dockerfiles and upstream library shard hydration exposed supply-chain drift surfaces (floating base-image tags, unverified binary downloads, floating `--branch main` clones of `dpshde/interleaf-library`, and mismatched Rust/Go versions across CI, release workflows, and Dockerfiles).

## Decision

### 1. Dual-Engine Hybrid Routing (Edge WASM + Single-Source Rust Container)

Route each `/v1/library/*` request to whichever engine is strictly faster while using **`crates/interleaf-core` as the single parser/QL source of truth on both sides**:

- **Edge WASM (`interleaf-core-wasm` inside the Cloudflare Worker):**
  - Serves `verses`, `chapters`, `lexicon`, `interlinear`, global typed `xrefs` (`global/xrefs-typed.leaf.gz` in Static Assets), and `?format=leaf` responses directly at the user's nearest PoP (`50–90 ms`, `0` R2 reads, `0` container hops).
  - Acts as the automatic zero-stall fallback whenever the container is disabled (`INTERLEAF_DISABLE_CONTAINER=1`), booting, or above its per-minute cap.
- **Persistent Single-Source Rust Container (`interleaf-core-rust`, `crates/interleaf-library-server`):**
  - Thin `#![forbid(unsafe_code)]` native `x86_64` HTTP server (`701 KB` stripped binary, zero external HTTP/JSON crates) linking `crates/interleaf-core` (`features = ["full"]`) directly. Deletes `containers/blood-ql/` (`-2,856 LOC`) and `BLOOD_UNSUPPORTED_QUERY_RE`.
  - Reads pre-sharded chapter files (`1,338` `.leaf` files) and `global-chains.leaf` from the container's local SSD (`4 GB` disk), backed by a bounded `96 MiB` chapter LRU cache and a lossless pack/byte streaming prefilter for whole-Bible scans.
  - Serves chapter-scoped commentary/Strong's joins, `chains`, multi-pack queries, unscoped Strong's commentary queries (e.g. `notes where strongs = G4309`), and full `299 MB` whole-Bible scans (including `POST /mcp/public` automatic escalation when edge WASM would return `422`).
  - Self-hosters without Docker or on Cloudflare Workers Free can set `INTERLEAF_DISABLE_CONTAINER=1` to deploy pure edge-WASM mode cleanly.

### 2. Bounded Cost & Reliability Guardrails (`worker/blood-ql-do.ts`, `cloudflare.config.ts`)

Keep the existing Durable Object class name `BloodQlDO` and container name `interleaf-blood-ql` to avoid a destructive DO namespace migration:

- **Fixed-ceiling container topology:** Single `basic` instance (`1 GiB` RAM, `0.25 vCPU`, `4 GB` disk), `maxInstances: 1`, pinned to `ENAM`, `enableInternet: false`.
- **DO hibernation:** Do **not** attach `ctx.waitUntil(container.monitor())` in `BloodQlDO`'s constructor (which prevents DO hibernation and bills ~`336k GB-s/mo`). Instead, pair a 4-minute DO alarm with a 10-minute container inactivity timeout so the container stays warm 24/7 while the DO isolate hibernates between requests (`~$0/mo` DO duration).
- **Fail-fast warmup (`< 1 ms`):** During a cold VM boot or deploy rollout, `BloodQlDO` kicks off background warmup and returns `503` in `< 1 ms` so `worker/library-api.ts` immediately falls back to edge WASM instead of stalling requests for seconds.
- **Global active-CPU ceiling:** `MAX_CONTAINER_REQ_PER_MIN = 120` bounds worst-case container active CPU even under a botnet cache-miss flood (excess traffic falls back to edge WASM / edge cache).

### 3. Mechanical Supply-Chain & Toolchain Pinning (`scripts/verify-v11n.ts` Section `5f-8`)

Extend [ADR 0012](./0012-public-repo-config-boundary-and-supply-chain-hygiene.md) with mechanical verification in `scripts/verify-v11n.ts` Section `5f-8` (run in `bun run check` and CI):

- Every Dockerfile `FROM` (`containers/library-ql/Dockerfile`, `cli/Dockerfile.ssh`) MUST pin an immutable `@sha256:<64-hex>` digest.
- Every `curl`/`wget` binary or archive download in Dockerfiles or build scripts MUST verify an explicit `sha256sum -c` checksum.
- All `dpshde/interleaf-library` fetches (`scripts/sync-ql-shards.mjs`, `containers/library-ql/Dockerfile`) MUST pin the single-source 40-char `INTERLEAF_LIBRARY_COMMIT_SHA` exported from `scripts/library-contract.mjs` (no floating `--branch main`).
- Rust and Go toolchain versions and Action SHAs MUST remain aligned across `.github/workflows/{ci,release,ios-testflight}.yml`, `.github/actions/setup/action.yml`, `crates/Cargo.toml`, `cli/go.mod`, and all Dockerfiles.

## Consequences

### Empirical Measurements (`58055f3` vs. Rejected Blood `0.0.28` Prototype & Edge-Only)

| Metric | Edge WASM Only | Blood `0.0.28` Container (rejected) | Single-Source Rust Container (`58055f3`) |
| --- | --- | --- | --- |
| Duplicate parser/QL code | `0 LOC` | `2,856 LOC` + regex shim | **`0 LOC`** (`crates/interleaf-core`) |
| Binary size / `unsafe` | WASM | `1.0 MB` / Blood runtime | **`701 KB`** / `#![forbid(unsafe_code)]` |
| Container boot time | — | `616 ms` | **`70 ms`** (`8.8×` faster) |
| Steady RSS (`1 GiB` cap) | — | `637 MiB` (`62%`) | **`115.5 MiB`** (`11%`, `5.5×` lower) |
| Local `Q1` (`ROM.8` + `G4151`) | — | warm only | **`2.8 ms` warm / `7.6 ms` cold** (`215/215` hits) |
| Local unscoped `G4309` (`Q1b`) | `HTTP 422` | — | **`3.0 ms`** |
| Local whole-Bible `299 MB` (`Q7`) | `HTTP 422` | — | **`228–259 ms`** |
| Invalid syntax (`notes where ===`) | `HTTP 400` | `HTTP 200` (drift) | **`HTTP 400`** (`0.41 ms`, exact `E016` parity) |
| Live prod (`CMH` → `ENAM`, warm) | `314–940 ms` cold / `422` unscoped | `135–160 ms` | **`55–82 ms`** edge WASM · **`96–150 ms`** 1-ch/chains/unscoped · **`427 ms`** 12-ch · **`763 ms`** MCP `299 MB` scan |

### Monthly Cost Ceiling (Cloudflare Workers Paid, after removing unused `mathua-scripture-container`)

With `1 × basic` (`1 GiB` RAM, `0.25 vCPU`, `4 GB` disk) active 24/7 (`730 h/mo`) and full Paid plan included allowances (`25 GiB-hr` memory, `375 vCPU-min`, `200 GB-hr` disk):

- **Memory:** `(730 − 25) GiB-hr × $0.0000025/GiB-s × 3600` = **`$6.35/mo`**
- **Disk:** `(2,920 − 200) GB-hr × $0.00000007/GB-s × 3600` = **`$0.69/mo`**
- **Active vCPU / DO duration / R2 / Egress:** **`~$0.00/mo`** (bounded by `MAX_CONTAINER_REQ_PER_MIN = 120`, DO hibernation, `enableInternet: false`, and edge caching)
- **Expected steady-state total:** **`~$7.04/mo`** (hard-capped by `maxInstances: 1`).

## Flip Triggers

- **Scale beyond `maxInstances: 1`:** Only if sustained p95 cache-miss traffic routinely trips `MAX_CONTAINER_REQ_PER_MIN = 120` (evidenced by elevated `edge-wasm` fallback rate in Worker observability) and the budget explicitly allows `+$7/mo` per additional regional instance.
- **Retire the container entirely:** If Cloudflare Workers ever raises isolate memory/asset limits enough to serve `299 MB` indexed shards at `< 100 ms` purely at the edge for `$0` container cost.
- **Re-evaluate Blood for server workloads:** Only after [ADR 0014](./0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md) Gate B clears (so Blood becomes the single-source core rather than a duplicate implementation).
