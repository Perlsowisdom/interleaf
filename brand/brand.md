---
for: Every brand, copy, UI, or visual task for Interleaf.
---

# Brand

**Interleaf** is *"digital notes you can pass on"* — the last home for your Bible annotations outside a physical Bible: an open-source, plain-text Bible study format (`.leaf`) readable in a hundred years, a zero-dependency single-source Rust engine (`interleaf-core`) built so **any Bible app can support `.leaf` import and export**, and a calm MIT reference reader.

## Core Positioning & Metaphor
- **Open format for Bible apps first; Reference Reader second:** Interleaf is not a competing walled-garden Bible app. Bible apps adopt `.leaf` import/export today via zero-dependency native/WASM SDKs (SwiftPM, Android/Kotlin AAR, npm/WASM, Rust, Python, Go, Blood) and can step into **live cross-app sync via OAuth 2.1 + scoped API keys** (preview) next without changing their data model. The Web (`interleaf.bible/`) and iOS apps are MIT open-source **reference readers** proving the format works.
- **Interleaved Bibles:** Named after historic Bibles bound with blank study leaves between printed Scripture pages. An entire 50-year study—highlights, margin notes, cross-reference chains, reading logs, and optional Strong's rules—lives in one readable, git-friendly UTF-8 text file (~2–3 MB).
- **Uncut Washi Sheet:** Visually expressed as one continuous folded sheet of Japanese kozo paper (`Vermilion Kozo` + `Fold White` + `Matte Sumi Ink`), refusing SaaS Bible-app mockups and dark developer-terminal tropes.
- **Four Practical Pillars:**
  1. **Add `.leaf` to any Bible app in an afternoon:** Embed one zero-dependency engine across iOS, Android, Web, and desktop—85-book `v11n: eng` validation, canonical formatter, 3-way merge, and conformance vectors included, with zero Bible text corpus or server required for Part I.
  2. **Zero lock-in & free onboarding:** Users bring highlights and notes from YouVersion, Logos, Obsidian, or `route.bible` via `interleaf-import` and export `.leaf`, Markdown, or Git anytime.
  3. **One heirloom file:** Plain UTF-8 syntax anyone can read in a text editor sixty years from now, or pass to a son or daughter (`by human:clara`).
  4. **Path to live sync:** Adopt file-based `.leaf` import/export today; plug the exact same canonical format into OAuth 2.1 + API-key live sync (`/v1/leaf`, currently in preview) when public third-party sync launches.
- **Strict human–AI boundary (Trust Pillar):** Every file declares `by <actor>`. AI-authored artifacts (`ai:*`) stay strictly marked `proposed` until a human explicitly stamps `verified human:<id> YYYY-MM-DD`, which never erases the original `by ai:...` attribution. Never blur human study notes with AI suggestions in copy or UI.
- **Quiet agent support, never "agent-first":** Never describe Interleaf as "agent-first" in HTML titles, metadata, docs, or UI copy. Open plain-text portability across Bible apps and lifelong human ownership are the product; clean agent/MCP/CLI support is a quiet capability underneath.

## Naming & Stewardship
- `Interleaf` is the permanent project name (`.leaf` file extension).
- Free and open source under the MIT license. Maintained by Dylan Shade (DPS Labs).
- Never fabricate user counts, testimonials, or paid pricing tiers. Label multi-decade sample archives clearly as illustrative.
