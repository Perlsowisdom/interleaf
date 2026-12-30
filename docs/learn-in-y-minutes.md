---
title: "Interactive Tour"
seoTitle: "Interleaf (.leaf) Docs — Open Plain-Text Bible Notes Format & App SDKs"
description: "Add .leaf plain-text Bible note import and export to your Bible app with zero-dependency SDKs across Swift, Kotlin, JS/WASM, Rust, Python, and Go—and prepare for live OAuth & API-key sync."
section: ""
order: 1
---

# Interactive Tour

**Interleaf (`.leaf`)** is an open, plain-text format for portable Bible study notes. Support **`.leaf` import and export** in your Bible app today with one zero-dependency engine—and step into **live cross-app sync via OAuth 2.1 and API keys** next.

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

## Start Here

| Goal | Go to |
| --- | --- |
| **Add `.leaf` import & export** (Swift, Kotlin, JS, Rust, Python, Go) | [Add `.leaf` to Your App](/docs/automate/build-a-client) |
| **Live cross-app sync** via OAuth 2.1 & API keys | [Live Sync (Preview)](/docs/automate/live-sync) |
| **Format overview, spec & test vectors** | [What's Interleaf](/docs/what-is-interleaf) · [`/SPEC.md`](/SPEC.md) |
| **Import YouVersion, Logos & Obsidian** | [Importing Studies](/docs/workflows/importing) |
| **Embed widget, CLI/TUI & MCP** | [Embed Widget](/docs/automate/embed) · [CLI](/docs/automate/cli) · [MCP](/docs/automate/agents) |

## Part I at a Glance (All an App Needs for Import & Export)

Part I (`v1.0-rc1`) requires **no Bible text corpus, no query engine, and no backend**:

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
