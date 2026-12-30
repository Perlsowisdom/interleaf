---
title: "Interactive Tour"
seoTitle: "Interleaf (.leaf) Docs — Digital Notes You Can Pass On"
description: "Learn Interleaf (.leaf), an open plain-text Bible study format for readers and Bible apps: live interactive passage, SDKs for Swift/Kotlin/JS/Rust/Python/Go, and Live Sync preview."
section: ""
order: 1
---

# Interactive Tour

**Interleaf (`.leaf`)** is *"digital notes you can pass on"*—one plain-text UTF-8 file holding a lifetime of Bible study, built so **any Bible app can import and export it** today and sync it live via OAuth & API keys next.

Switch examples, inspect notes or cross-references, or edit `.leaf` inside `</>` below:

```interleaf live presets
by human:dylan

@ROM.8.1-3
  read 2026-12-19
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "law of the Spirit of life" #spirit [tr BSB]
  xref -> ROM.5.1 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    Forensic acquittal answers [[ROM.5.16]].
```

## Choose Your Path

| Path | Start Here |
| --- | --- |
| **For Bible App Developers** | [Add `.leaf` to Your App](/docs/automate/build-a-client) (Swift, Kotlin, JS, Rust, Python, Go) · [Live Sync (Preview)](/docs/automate/live-sync) · [Embed Widget](/docs/automate/embed) |
| **For Readers** | [Open Web Reader](/) · [Import YouVersion, Logos & Obsidian](/docs/workflows/importing) · [CLI Quickstart](/docs/quickstart) |
| **Format & Spec** | [What's Interleaf](/docs/what-is-interleaf) · [`/SPEC.md`](/SPEC.md) · [`/vectors/v0.1.json`](/vectors/v0.1.json) |

## Part I at a Glance

Part I (`v1.0-rc1`) is everything a reader or Bible app needs—**zero Bible text corpus, zero query engine, zero backend**:

| Construct | Example | Guide |
| --- | --- | --- |
| Header & attribution | `by human:dylan` · `[by ai:claude]` | [Human–AI Provenance](/docs/language/provenance) |
| Canonical verse anchor | `@ROM.8.1-3` · `@ISA.52.13-53.12` | [References & Versification](/docs/language/references) |
| Highlights & margin notes | `mark gold "phrase" #tag [tr BSB]` · `note:` | [Marks, Notes, Xrefs & Reads](/docs/language/annotations) |
| Xrefs, chains & read logs | `xref -> ISA.53.5 [rel fulfills]` · `read 2026-12-19` | [Marks, Notes, Xrefs & Reads](/docs/language/annotations) |

## Optional Part II: Live Query Runner

Part II adds declarative `where` queries and Strong's `rule` layers—optional for readers and power tools, never required to ship `.leaf` import/export ([Query Language](/docs/query/queries)):

```query live
artifacts where trusted = false
```
