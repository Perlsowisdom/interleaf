---
name: interleaf-media-study
description: >-
  Analyze a movie, TV show, book, album, or video game through Scripture, Greek/Hebrew
  lexicons, and 1,800 years of church commentary via the public Interleaf Library MCP
  (interleaf-library), then generate, validate, and file a canonical .leaf study file
  into interleaf-library/modern-media/. Use when asked to run a film or media analysis
  through Interleaf MCP, turn a media reflection into a .leaf study, or add a work to
  modern-media/.
---

# Interleaf Modern Media Study Skill

Turn any movie, show, book, album, or game (from either a bare title or the user's draft analysis) into a Scripture-grounded theological study backed by the `interleaf-library` MCP, saved as a validated `.leaf` file in `interleaf-library/modern-media/`.

## Prerequisites

- **`interleaf-library` MCP** configured (`https://interleaf.bible/mcp/public`, zero-auth Streamable HTTP; `20/min` rate limit).
- Local `interleaf-library` checkout (default: `/Users/dylanshade/Developer/interleaf-library`, or ask if elsewhere).
- Optional: local `interleaf` CLI (`interleaf fmt` / `interleaf check`) for formatting idempotency.

## Workflow

### 1. Decompose the Work into 3–5 Theological Movements

Extract 3–5 concrete narrative or symbolic movements from the user's notes (or the work itself):
- Anchor each movement in specific plot points, characters, or motifs—not vague themes.
- Include **both** deep resonances with Scripture **and** at least one **point of theological tension or friction** where historic Christian orthodoxy qualifies or pushes back against the work's framing. Avoid flattening stories into forced allegory.

### 2. Ground Every Movement via `interleaf-library` MCP

Batch focused queries (staying under `20 req/min` on `https://interleaf.bible/mcp/public`):
- **`interlinear_passage` & `lexicon_lookup`**: Find 2–4 genuine Greek/Hebrew Strong's anchors whose lexical nuance sharpens the analysis (e.g., `G5179` *týpos* = "pattern / scar", `G3749` *ostrákinos* = "frail earthenware", `G769` *asthéneia* = "weakness / frailty").
- **`library_passage` & `library_query`**: Pull real Church Fathers, Reformers, creeds, and classic commentaries across the 54-pack library.
- **Zero fabricated citations**: Quote or summarize *only* text actually returned by the MCP, crediting the exact voice (`Augustine`, `Chrysostom`, `Cyprian`, `Calvin`, `Geneva`, `Wesley`, etc.).

### 3. Author a Canonical `.leaf` File

Follow the Interleaf `.leaf` spec strictly so the file passes with `0` errors and `0` warnings:

```text
title "<Work Title> (<Year>) — <Core Theme>"
v11n eng
by ai:<model-slug>
date YYYY-MM-DD

@BOOK.CH.V
  mark gold "exact phrase from BSB" #media #<work-slug> #<theme>
  xref -> OTHER.1.1 [rel parallel]
  note: #media #<work-slug> #<theme>
    Indented 4-space note body connecting the film's movement, original-language
    lexical nuance, historic commentary voice, and [[OTHER.1.1]] wikilinks.

chain "<Work Title>: <Arc Name>" [rel parallel]
  BOOK.1.1 -> BOOK.2.2 -> BOOK.3.3
```

**Hard rules:**
1. **Strict provenance**: Stamp AI-authored files `by ai:<model-slug>` (bare slug, no spaces). Never forge `by human:<id>` or `verified human:<id>`—entries stay `proposed` until a human verifies them.
2. **Valid `v11n eng` coordinates**: Uppercase 3-letter USFM book codes (`GEN`, `PSA`, `ISA`, `MAT`, `JHN`, `ROM`, `2CO`, `EPH`, `1TI`, `HEB`, `1JN`, `REV`).
3. **Allowed `mark` styles**: `gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`.
4. **Allowed `xref` / `chain` `rel` values only**: `quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`, `see` (other values trigger `W004`).
5. **Formatting**: 2-space indented directives under `@REF`; 4-space indented body lines under `note:` (never inline `note: text`). Always include `#media` and `#<work-slug>` tags on notes.

### 4. Validate & Format

1. Run `leaf_validate` (via `interleaf-library` MCP) on the full `.leaf` content.
2. Fix every error (`E001`–`E019`) and warning (`W001`–`W007`) until `valid: true` and `diagnostics: []`.
3. If local `interleaf` CLI is available, run:
   ```bash
   interleaf fmt --write <path-to-leaf> && interleaf check <path-to-leaf>
   ```

### 5. File into `interleaf-library/modern-media/` & Update Index

1. Write the validated file to `modern-media/<work-slug>.leaf` (top-level alongside `showcase/`, **outside** `leaf/` and `packs.json` so the 54 historical packs and Hugging Face Parquet dataset remain untouched).
2. Add or update its row in `modern-media/README.md` with:
   - Work title, year/medium, core theme, and artifact/chain summary.
   - A live Interleaf Web Reader link anchored to the file's first `@REF`:
     `https://interleaf.bible/?follow=https%3A%2F%2Fraw.githubusercontent.com%2Fdpshde%2Finterleaf-library%2Fmain%2Fmodern-media%2F<work-slug>.leaf&ref=<FIRST_REF>`
3. In your chat response:
   - Present the theological analysis concisely with inline Markdown Scripture links (e.g., `[John 20:25](https://route.bible/jhn.20.25)`).
   - Report exact validation results (`artifacts`, `chains`, `0` errors, `0` warnings).
   - State explicitly that changes were left local unless the user asked to commit and push.
