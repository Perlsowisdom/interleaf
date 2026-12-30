# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary users:** Developers and founders building Bible apps, study tools, and reading plugins who want to offer portable `.leaf` import and export today (using zero-dependency native/WASM SDKs across Swift, Kotlin, JS/TS, Rust, Python, Go, and Blood) and prepare for live cross-app `.leaf` sync via OAuth 2.1 + API keys next.
- **Co-primary beneficiaries (end readers):** Serious Bible readers who mark, annotate, and cross-reference Scripture over years and decades—and want digital notes they own outright, can move freely between Bible apps, and can pass on to their children without losing them to a shut-down app or subscription.

## Product Purpose

Interleaf is an open-source plain-text Bible study format (`.leaf`), a single-source zero-dependency Rust core (`interleaf-core`, published across SwiftPM, Android/Kotlin Maven Central, npm/WASM, crates.io, PyPI, Go, and Blood), and MIT open-source reference readers (Web, iOS, CLI/TUI). It lets a person store an entire 50-year Bible study—highlights (`mark`), margin notes and outlines (`note:`), cross-references (`xref`), reading logs (`read`), topical chains (`chain`), and optional Strong's inductive rules (`rule`)—in **one readable UTF-8 text file** (~2–3 MB) that works across any supporting Bible app and outlives every app.

Success on `/landing` and `/docs` means a Bible app developer immediately grasps: (1) how simple Part I `.leaf` is to support for import and export with zero backend or Bible corpus, (2) which single-source SDK drops straight into their stack in an afternoon, (3) how adopting `.leaf` import/export today puts them one step away from upcoming public OAuth 2.1 + API-key live sync, and (4) why readers trust apps that let them own and carry their notes.

## Positioning

**Digital notes you can pass on** — one open plain-text `.leaf` file for readers and every Bible app:
- **Drop-in `.leaf` import & export today:** Bible apps embed one zero-dependency engine (Swift, Kotlin, JS/TS, Rust, Python, Go, Blood) to read, write, format, validate (85-book `v11n: eng`), and 3-way merge `.leaf` files with zero Bible text corpus and zero server requirement.
- **Free user migration via `interleaf-import`:** Supporting `.leaf` immediately gives any app tested import/export converters for YouVersion, Logos, Obsidian/Markdown, `route.bible`, Olive Tree, Readwise, TSK/OpenBible, CSV, HTML, and JSON—plus 49 open-licensed `.leaf` commentaries and cross-reference packs.
- **Path to live cross-app sync (Preview):** File-based `.leaf` import/export is Stage 1; public third-party live sync over `/v1/leaf` via OAuth 2.1 + PKCE and scoped user API keys is Stage 2 (currently in preview), built on the exact same canonical `.leaf` document and 3-way merge semantics.
- **Simple, human-readable heirloom syntax:** 50 years of study fit in one plain UTF-8 file any person can read in a text editor sixty years from now or pass down to their children.
- **Strict human–AI provenance (supporting trust pillar):** Every file declares `by <actor>` (with optional `via <actor>` mediation). AI- or tool-authored and mediated artifacts (`by ai:*`, `by tool:*`, `via ai:*`, `via tool:*`) remain `proposed` until a human stamps `verified human:<id> YYYY-MM-DD`, never erasing original attribution—giving Bible apps shipping AI features a clean, auditable boundary out of the box.
- **MIT Reference Readers, not a walled garden:** The Web (`interleaf.bible/`) and iOS readers prove the format works end-to-end and give users a calm local-first home, rather than competing against participating Bible apps.

## Operating Context

- Daily and lifelong Scripture study across translations (anchored to canonical Book–Chapter–Verse coordinates under `v11n eng`, all 85 books: 66 Protestant / 1,189 chapters + 19 Deuterocanonical / 217 chapters—never locked to one Bible translation).
- Passing down a personal study archive to children, family members, small groups, or migrating into future apps.
- Local-first by default in the web reader (`IndexedDB`, zero account required), with optional `route.bible` live sync (`UserLeafDO` as primary sync), local folder/Obsidian sync, and optional one-way automatic GitHub backup.
- Standalone `interleaf` Go CLI, Bubbletea TUI, and stdio MCP server for checking, formatting, querying, merging, importing, syncing, and exporting `.leaf` files.

## Capabilities and Constraints

- **Confirmed capabilities:**
  - Formal two-part spec (`SPEC.md`): Part I Core Data Format (`v1.0-rc1`: `mark`, `xref`, `note:`, `read`, `chain`, `#tags`, `[metadata]`, `by`/`via`/`verified`) and Part II Optional Rules, Query & Authoring Extensions (`rule`, `where` queries, `::: ... :::` draft containers & offline `convert`).
  - Zero-dependency Rust core (`interleaf-core`) compiled to WASM (`interleaf-wasm`) and C-FFI (`interleaf-ffi`) across Web, Cloudflare Worker, npm, Go, Python, SwiftPM, and Android—plus a clean-room pure-Blood Part I library (`packages/blood` / `dpshde/leaf-blood`); parses 20,000 annotations (~1.2 MB, a 50-year study archive) in ~100 ms in WASM; 85-book Paratext `v11n: eng` verse bounds (66 Protestant / 1,189 chapters + 19 Deuterocanonical / 217 chapters) validated offline.
  - Self-contained conformance test suite (`vectors/v0.1.json`) verified across Rust, TypeScript, npm, Go, Python, SwiftPM, Android, and Blood.
  - Multi-format importers (`route.bible`, YouVersion, Logos, Obsidian/Markdown, CSV/Readwise, TSK/OpenBible, JSON) and exporters (`.leaf`, Markdown, Obsidian vault, Git `.bundle`).
  - Live web reader at `/` paired with the Uncut Washi Sheet landing page at `/landing` and native SwiftUI iOS app (`ios/`).
- **Licensing & pricing:** 100% free and open-source (MIT license). No paid tier or commercial plans.
- **Terminology (from `brand/voice.md`):** Use `artifact` (not "item"/"record"), `proposed` / `verified` for AI provenance, `margin note` or `sidenote` (not "comment"/"card"), `.leaf file` (not "project"/"database").

## Brand Commitments

- **Permanent name:** Interleaf (`.leaf` file extension), named after historic interleaved Bibles bound with blank study pages between printed Scripture leaves.
- **Maintainer:** Dylan Shade (DPS Labs), MIT licensed.
- **Voice:** Calm, concrete, and durable—warm, scholarly, and direct. Respect Scripture without being stuffy, cute, gamified, or preachy. Prefer real `.leaf` artifacts and measured numbers over SaaS slogans. No decorative emojis.
- **Visual system:** Binding visual, color, typography, and component specification lives in `DESIGN.md` (`Uncut Washi Sheet` for Landing, `Paper` & `Ink` for Reader, Omnibox, Graph View, Docs, and iOS).

## Evidence on Hand

- Working `.leaf` sample files: `examples/romans-8-study.leaf`
- Specification & conformance suite: `SPEC.md`, `vectors/v0.1.json`
- Measured metrics from `README.md` / `docs/what-is-interleaf.md`: `85` validated books (`1,189` Protestant + `217` Deuterocanonical chapters under `v11n eng`), `~1–2 MB` for a 50-year study file, `20,000` annotations parsed in `~100 ms` in WASM
- Working web reader & WASM engine in `src/` and `crates/`
- Documentation in `docs/` (`quickstart.md`, `what-is-interleaf.md`, language, query, workflows, automate)
- **Absences (do not fabricate):** No customer testimonials, user counts, press quotes, reviews, or commercial pricing tiers. Any multi-decade family `.leaf` study excerpts shown for demonstration must be clearly framed/labeled as illustrative examples.

## Product Principles

1. **The file is the heirloom, not the app.** Every surface should make the `.leaf` file feel tangible, readable, and permanently owned by the reader.
2. **Syntax for everyone.** Show real `.leaf` lines and real queries cleanly enough that both an everyday Bible reader and a developer immediately grasp how simple and durable it is.
3. **Zero lock-in by proof, not promise.** Demonstrate import/export portability across apps and plain text directly.
4. **Honest provenance.** Keep human study unmistakably distinct from AI suggestions—never blur authorship.
5. **Reverent clarity over SaaS noise.** Let Scripture, real study artifacts, and quiet craft carry persuasion—never hype, gamification, or synthetic social proof.

## Accessibility & Inclusion

- WCAG AA contrast minimum (`>= 4.5:1` body text, `>= 3:1` large text) across light/dark surfaces.
- Full keyboard navigation, visible focus states, and `prefers-reduced-motion` support.
- Readable typography and comfortable measure suitable for long-form Scripture reading and older eyes as well as younger readers.
