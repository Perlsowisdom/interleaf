# ADR 0021: Delegate Deterministic Scripture Search to `urim-search` Crate (`v10-Det`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Supersedes:** [ADR 0005](./0005-zero-ml-deterministic-scripture-search-seam.md) (vendored `route.bible` `v6-Det` copy)
- **Follows:** [ADR 0020](./0020-v10-det-red-team-hardening-full-canon-cg-and-unhandicapped-holdout.md)
- **Scope:** `crates/interleaf-core/Cargo.toml`, `crates/interleaf-core/src/search.rs`, `crates/interleaf-core/src/query.rs`, `crates/interleaf-core/src/bridge.rs`, `scripts/sync-search-pack.mjs`, `AGENTS.md`, `docs/`

## Context

Through ADR 0005 and ADR 0017–0020, `crates/interleaf-core/src/search.rs` grew into a `5,238`-line copy of the deterministic zero-ML Scripture search engine (`v10-Det`, `SearchPackV3`), duplicated alongside `route.bible` and synced manually via hash comparison.

We have now extracted and open-sourced the standalone single-source search engine repository **`dpshde/urim-search`** (`https://github.com/dpshde/urim-search`) and published it to crates.io, npm, PyPI, and GitHub Releases via tokenless OIDC (`v0.1.3`). Crucially, the `urim-search` Rust crate itself enforces the exact same core invariants as `interleaf-core`:
- **Zero external crate dependencies** (`std`-only)
- **`#![forbid(unsafe_code)]`**
- Identical `CorpusVerse`, `SearchPack`, `FlatSearchPack`, `ScriptureSearchEngine`, `ScriptureSearchResponse`, and JSON wire schema

Continuing to carry a `5,000+`-line copy of `engine.rs` inside `interleaf-core` created unnecessary drift risk and upkeep across Interleaf and `route.bible`.

## Decision

1. **Preserve strict zero-dependency Part I Core (`default = []`):**
   - Default `interleaf-core` (`.leaf` canon, `v11n: eng`, refs, parser, diagnostics, formatter, canonicalizer, phrase spans, and 3-way sync merge) keeps **zero external crates**.
2. **Delegate Part II (`features = ["full"]`) Scripture search directly to crates.io `urim-search`:**
   - Gate `urim-search = { version = "0.1.3", optional = true }` behind `full = ["dep:urim-search"]` in `crates/interleaf-core/Cargo.toml`.
   - Re-export `urim_search::CorpusVerse` directly from `crates/interleaf-core/src/query.rs` (zero struct conversion or allocation overhead; Strong's normalization stays in `parse_corpus_tsv`).
   - Collapse `crates/interleaf-core/src/search.rs` from `5,238` lines to a thin re-export facade (`pub use urim_search::engine::*;`) plus Interleaf's integration tests (`-5,017` net lines removed from `interleaf-core`).
3. **Single upstream upgrade workflow (`urim-search` → Interleaf):**
   - All future search engine, Context Guard, and pack improvements happen once in `dpshde/urim-search`.
   - Interleaf updates by bumping `urim-search` in `crates/interleaf-core/Cargo.toml` and running `mise run sync:search && mise run sync`, propagating symmetrically across Web WASM, iOS XCFramework, Go CLI, npm, Python, SwiftPM, and Android JNI.

## Consequences

- **Net `-5,017` lines** deleted from `crates/interleaf-core/src/search.rs` with zero behavioral regressions (`37/37` Part I tests, `91/91` full tests, `100%` golden parity in `mise run check:search`, full `bun run check`, and native iOS XCTests).
- Zero transitive third-party crates added (`urim-search` is first-party, MIT-licensed, `std`-only, `#![forbid(unsafe_code)]`).

## Flip Triggers

- If `urim-search` ever introduces external dependencies, `unsafe` code, or breaks WASM size budgets (`adr/0009`), pin the last compliant release or vendor a minimal frozen fork before upgrading.
