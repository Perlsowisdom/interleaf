#![forbid(unsafe_code)]

//! Single-source native HTTP/1.1 server for the Interleaf Open Library QL container.
//!
//! Links `crates/interleaf-core` directly (zero duplicate parser/QL code, zero external HTTP/JSON
//! dependencies) and keeps steady RSS ~115 MiB via a bounded 96 MiB parsed-chapter LRU +
//! OS page-cached local chapter shards + streaming whole-Bible prefiltering.

use interleaf_core::{
    evaluate_query_with_index, lift_query, parse_document, parse_json, parse_ref,
    parse_top_level_query, push_json_blame_pub, push_json_escaped, push_json_opt_str,
    push_json_str_array, push_json_usize, split_top_level_and, CorpusIndex, ParsedDocument,
    QueryOrderBy, QueryResult, QueryResultItem, BOOKS,
};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const DEFAULT_PORT: u16 = 8789;
const MAX_QUERY_LEN: usize = 512;
const DEFAULT_LIMIT: usize = 100;
const MAX_LIMIT: usize = 500;
const CHAPTER_LRU_MAX_BYTES: usize = 96 * 1024 * 1024;
// Bounded concurrency guardrails for the single 0.25 vCPU / 1 GiB Firecracker container:
// - Fixed 16-thread connection pool + bounded queue of 16 sockets (eliminates unbounded thread::spawn).
// - Hard 4-slot active query semaphore (`QueryLimiter`) bounds peak scratch RAM (< 400 MiB) and
//   keeps `/health` completely unblocked while preventing CPU thrashing on burst cache misses.
const WORKER_POOL_THREADS: usize = 16;
const MAX_QUEUED_CONNECTIONS: usize = 16;
const MAX_CONCURRENT_QUERIES: usize = 4;
const QUERY_PERMIT_WAIT_MS: u64 = 2_500;
// Compact 7-gram `[a-z ]` chapter bitset index: 131,072 hashed buckets x 22 u64 words (up to 1,408
// chapters) = 22.0 MiB constant RAM, 0 false negatives, ~1 us lookup. 7-grams eliminate accidental
// English n-gram co-occurrence across 220 KB chapters (e.g. `"aith al"` / `"ith alo"` / `"th alon"`
// for `"faith alone"` and `"l prese"` / `"al pres"` for `"real presence"`).
const NGRAM_LEN: usize = 7;
const NGRAM_BUCKETS: usize = 131_072;
const NGRAM_BUCKET_MASK: usize = NGRAM_BUCKETS - 1;
const NGRAM_WORDS_PER_BUCKET: usize = 22; // 1,408 chapter bits (> 1,338 chapters)
const NGRAM_INDEX_U64S: usize = NGRAM_BUCKETS * NGRAM_WORDS_PER_BUCKET;
const NGRAM_INDEX_BYTES: usize = NGRAM_INDEX_U64S * 8; // 23,068,672 bytes (22.00 MiB)
const ENGINE_NAME: &str = "interleaf-core-rust";

#[inline]
fn ngram_sym(b: u8) -> Option<u64> {
    let low = b.to_ascii_lowercase();
    if low.is_ascii_lowercase() {
        Some((low - b'a') as u64)
    } else if low == b' ' {
        Some(26)
    } else {
        None
    }
}

#[inline]
fn ngram_bucket(w: &[u8]) -> Option<usize> {
    let mut v = 0u64;
    for &b in w {
        v = v.wrapping_mul(27).wrapping_add(ngram_sym(b)?);
    }
    let h = (v ^ (v >> 21)).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    Some(((h ^ (h >> 28)) as usize) & NGRAM_BUCKET_MASK)
}

fn index_chapter_ngrams(data: &[u8], ch_idx: usize, index: &mut [u64]) {
    let word = ch_idx >> 6;
    if word >= NGRAM_WORDS_PER_BUCKET || data.len() < NGRAM_LEN {
        return;
    }
    let mask = 1u64 << (ch_idx & 63);
    for w in data.windows(NGRAM_LEN) {
        if let Some(bid) = ngram_bucket(w) {
            index[bid * NGRAM_WORDS_PER_BUCKET + word] |= mask;
        }
    }
}

fn needle_ngram_buckets(needle_lower: &[u8]) -> Vec<usize> {
    let mut ids: Vec<usize> = Vec::with_capacity(needle_lower.len().saturating_sub(NGRAM_LEN - 1));
    for w in needle_lower.windows(NGRAM_LEN) {
        if let Some(bid) = ngram_bucket(w) {
            if !ids.contains(&bid) {
                ids.push(bid);
            }
        }
    }
    ids
}

fn intersect_ngram_chapters(
    index: &[u64],
    bucket_ids: &[usize],
    num_chapters: usize,
) -> Option<[u64; NGRAM_WORDS_PER_BUCKET]> {
    if bucket_ids.is_empty() || index.len() < NGRAM_INDEX_U64S {
        return None;
    }
    let mut mask = [!0u64; NGRAM_WORDS_PER_BUCKET];
    let last_word = num_chapters >> 6;
    if last_word < NGRAM_WORDS_PER_BUCKET {
        let rem = num_chapters & 63;
        mask[last_word] = if rem == 0 { 0 } else { (1u64 << rem) - 1 };
        for w in (last_word + 1)..NGRAM_WORDS_PER_BUCKET {
            mask[w] = 0;
        }
    }
    for &bid in bucket_ids {
        let base = bid * NGRAM_WORDS_PER_BUCKET;
        for w in 0..NGRAM_WORDS_PER_BUCKET {
            mask[w] &= index[base + w];
        }
    }
    Some(mask)
}

#[inline]
fn bitset_contains(mask: &[u64; NGRAM_WORDS_PER_BUCKET], ch_idx: usize) -> bool {
    let w = ch_idx >> 6;
    w < NGRAM_WORDS_PER_BUCKET && (mask[w] & (1u64 << (ch_idx & 63))) != 0
}

fn glob_match(pattern: &str, value: &str) -> bool {
    let p = pattern.as_bytes();
    let v = value.as_bytes();
    let (mut pi, mut vi) = (0usize, 0usize);
    let mut star_p: Option<usize> = None;
    let mut star_v: usize = 0;
    while vi < v.len() {
        if pi < p.len() && p[pi].to_ascii_lowercase() == v[vi].to_ascii_lowercase() {
            pi += 1;
            vi += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_p = Some(pi);
            pi += 1;
            star_v = vi;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_v += 1;
            vi = star_v;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

fn has_top_level_or(expr: &str) -> bool {
    let b = expr.as_bytes();
    let mut depth = 0i32;
    let mut in_sq = false;
    let mut in_dq = false;
    let mut i = 0usize;
    while i < b.len() {
        let c = b[i];
        if in_dq {
            if c == b'\\' {
                i += 2;
                continue;
            }
            if c == b'"' {
                in_dq = false;
            }
            i += 1;
            continue;
        }
        if in_sq {
            if c == b'\\' {
                i += 2;
                continue;
            }
            if c == b'\'' {
                in_sq = false;
            }
            i += 1;
            continue;
        }
        match c {
            b'"' => in_dq = true,
            b'\'' => in_sq = true,
            b'(' => depth += 1,
            b')' => depth -= 1,
            b'o' | b'O' if depth == 0 && i + 2 <= b.len() => {
                let prev_ws = i == 0 || b[i - 1].is_ascii_whitespace() || b[i - 1] == b')';
                let next_r = i + 1 < b.len() && (b[i + 1] == b'r' || b[i + 1] == b'R');
                let after_ws = i + 2 < b.len() && (b[i + 2].is_ascii_whitespace() || b[i + 2] == b'(');
                if prev_ws && next_r && after_ws {
                    return true;
                }
            }
            _ => {}
        }
        i += 1;
    }
    false
}

fn contains_ascii_ci(haystack: &[u8], needle_lower: &[u8]) -> bool {
    let nlen = needle_lower.len();
    if nlen == 0 {
        return true;
    }
    if haystack.len() < nlen {
        return false;
    }
    let first = needle_lower[0];
    let first_up = first.to_ascii_uppercase();
    let last_idx = nlen - 1;
    let last = needle_lower[last_idx];
    let last_up = last.to_ascii_uppercase();
    let limit = haystack.len() - nlen;
    let mut i = 0;
    while i <= limit {
        let b = haystack[i];
        if b == first || b == first_up {
            let bl = haystack[i + last_idx];
            if bl == last || bl == last_up {
                let mut matched = true;
                let mut j = 1;
                while j < last_idx {
                    if haystack[i + j].to_ascii_lowercase() != needle_lower[j] {
                        matched = false;
                        break;
                    }
                    j += 1;
                }
                if matched {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

/// Lossless `@REF` / `chain` block prefilter for chapter shards and pack files.
/// Preserves `v11n`, `# === pack:... ===`, and `by ...` context while dropping individual
/// `@REF` / `chain` blocks that cannot match the pack filter, ASCII `text contains` needle,
/// or `by` prefix — shrinking `parse_document` input 20-50x on large files.
fn filter_leaf_blocks(
    text: &str,
    allowed_packs: Option<&HashSet<String>>,
    needle: Option<&[u8]>,
    by_prefix: Option<&[u8]>,
) -> String {
    let mut out = String::new();
    let mut cur_pack_allowed = true;
    let mut cur_pack_line = "";
    let mut cur_by_line = "by source:interleaf-library";
    let mut block_start: Option<usize> = None;

    let flush_block = |out: &mut String,
                       block: &str,
                       pack_allowed: bool,
                       pack_line: &str,
                       by_line: &str| {
        if !pack_allowed || block.is_empty() {
            return;
        }
        let bb = block.as_bytes();
        if let Some(nd) = needle {
            if !contains_ascii_ci(bb, nd) {
                return;
            }
        }
        if let Some(bp) = by_prefix {
            if !contains_ascii_ci(by_line.as_bytes(), bp) && !contains_ascii_ci(bb, bp) {
                return;
            }
        }
        if out.is_empty() {
            out.push_str("v11n eng\n");
        }
        if !pack_line.is_empty() {
            out.push_str(pack_line);
            out.push('\n');
        }
        out.push_str(by_line);
        out.push('\n');
        out.push_str(block);
        if !block.ends_with('\n') {
            out.push('\n');
        }
    };

    let bytes = text.as_bytes();
    let mut pos = 0usize;
    while pos < bytes.len() {
        let line_start = pos;
        let mut line_end = pos;
        while line_end < bytes.len() && bytes[line_end] != b'\n' {
            line_end += 1;
        }
        let next_pos = if line_end < bytes.len() { line_end + 1 } else { line_end };
        let line = &text[line_start..line_end];
        let trimmed = line.trim();

        if !line.starts_with(' ') && !line.starts_with('\t') && !trimmed.is_empty() {
            if let Some(rest) = trimmed.strip_prefix("# === pack:") {
                if let Some(bs) = block_start.take() {
                    flush_block(&mut out, &text[bs..line_start], cur_pack_allowed, cur_pack_line, cur_by_line);
                }
                cur_pack_line = trimmed;
                if let Some(allowed) = allowed_packs {
                    cur_pack_allowed = rest
                        .find(" ===")
                        .map(|end_id| allowed.contains(&rest[..end_id].trim().to_ascii_lowercase()))
                        .unwrap_or(false);
                } else {
                    cur_pack_allowed = true;
                }
                pos = next_pos;
                continue;
            }
            if trimmed.starts_with("by ") {
                if let Some(bs) = block_start.take() {
                    flush_block(&mut out, &text[bs..line_start], cur_pack_allowed, cur_pack_line, cur_by_line);
                }
                cur_by_line = trimmed;
                pos = next_pos;
                continue;
            }
            if trimmed.starts_with("v11n ") || trimmed.starts_with("title ") {
                if let Some(bs) = block_start.take() {
                    flush_block(&mut out, &text[bs..line_start], cur_pack_allowed, cur_pack_line, cur_by_line);
                }
                pos = next_pos;
                continue;
            }
            if trimmed.starts_with('@') || trimmed.starts_with("chain ") || trimmed.starts_with("rule ") {
                if let Some(bs) = block_start.take() {
                    flush_block(&mut out, &text[bs..line_start], cur_pack_allowed, cur_pack_line, cur_by_line);
                }
                block_start = Some(line_start);
                pos = next_pos;
                continue;
            }
        }
        pos = next_pos;
    }

    if let Some(bs) = block_start {
        flush_block(&mut out, &text[bs..], cur_pack_allowed, cur_pack_line, cur_by_line);
    }
    out
}

fn collect_inline_actors(line: &str, actors: &mut BTreeSet<String>) {
    let trimmed = line.trim();
    if let Some(rest) = trimmed.strip_prefix("by ") {
        if let Some(tok) = rest.split_whitespace().next() {
            let low = tok.trim_matches(|c| c == '"' || c == '\'' || c == ']').to_ascii_lowercase();
            if !low.is_empty() {
                actors.insert(low);
            }
        }
    }
    let mut search = line;
    while let Some(idx) = search.find("by source:") {
        let after = &search[idx + 3..];
        let end = after
            .find(|c: char| c.is_whitespace() || c == ']' || c == ',' || c == '"')
            .unwrap_or(after.len());
        let tok = after[..end].to_ascii_lowercase();
        if !tok.is_empty() {
            actors.insert(tok);
        }
        search = &after[end..];
    }
}

/// Build-time shard, per-pack SSD, trigram bloom & corpus TSV generator (invoked inside Dockerfile Stage 1).
fn build_shards(library_dir: &Path, corpus_json: &Path, out_dir: &Path) -> Result<(), String> {
    let t0 = Instant::now();
    let ch_dir = out_dir.join("chapters");
    let packs_dir = out_dir.join("packs");
    let gl_dir = out_dir.join("global");
    fs::create_dir_all(&ch_dir).map_err(|e| format!("mkdir chapters: {e}"))?;
    fs::create_dir_all(&packs_dir).map_err(|e| format!("mkdir packs: {e}"))?;
    fs::create_dir_all(&gl_dir).map_err(|e| format!("mkdir global: {e}"))?;

    // 1. Convert tracked src/data/corpus.json -> corpus-bsb-strongs.tsv
    let corpus_raw = fs::read_to_string(corpus_json).map_err(|e| format!("read corpus.json: {e}"))?;
    let corpus_val = parse_json(&corpus_raw)?;
    let verses = corpus_val
        .get("verses")
        .and_then(|v| v.as_arr())
        .ok_or("corpus.json missing verses array")?;
    let mut tsv = String::with_capacity(11 * 1024 * 1024);
    for row in verses {
        let Some(cols) = row.as_arr() else { continue };
        let r = cols.first().and_then(|v| v.as_str()).unwrap_or("");
        if r.is_empty() {
            continue;
        }
        let bsb = cols
            .get(1)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace(['\t', '\r', '\n'], " ");
        let kjv = cols
            .get(2)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace(['\t', '\r', '\n'], " ");
        let mut ents = String::new();
        if let Some(arr) = cols.get(3).and_then(|v| v.as_arr()) {
            for (i, e) in arr.iter().enumerate() {
                if let Some(s) = e.as_str() {
                    if i > 0 {
                        ents.push('|');
                    }
                    ents.push_str(s);
                }
            }
        }
        let mut strongs = String::new();
        if let Some(arr) = cols.get(4).and_then(|v| v.as_arr()) {
            for (i, c) in arr.iter().enumerate() {
                if let Some(s) = c.as_str() {
                    if i > 0 {
                        strongs.push(',');
                    }
                    strongs.push_str(s);
                }
            }
        }
        tsv.push_str(r);
        tsv.push('\t');
        tsv.push_str(&bsb);
        tsv.push('\t');
        tsv.push_str(&kjv);
        tsv.push('\t');
        tsv.push_str(&strongs);
        tsv.push('\t');
        tsv.push_str(&ents);
        tsv.push('\n');
    }
    fs::write(out_dir.join("corpus-bsb-strongs.tsv"), &tsv)
        .map_err(|e| format!("write corpus-bsb-strongs.tsv: {e}"))?;

    // 2. Partition all 54 open .leaf packs into 1,338 chapter files + global chains & typed xrefs
    let catalog_raw =
        fs::read_to_string(library_dir.join("catalog.json")).map_err(|e| format!("read catalog: {e}"))?;
    fs::write(out_dir.join("catalog.json"), &catalog_raw)
        .map_err(|e| format!("write catalog.json: {e}"))?;

    let cat_val = parse_json(&catalog_raw)?;
    let packs = cat_val
        .get("packs")
        .and_then(|v| v.as_arr())
        .ok_or("catalog.json missing packs")?;

    let mut chapter_bufs: HashMap<String, Vec<u8>> = HashMap::new();
    let mut chains_buf: Vec<u8> = Vec::with_capacity(2 * 1024 * 1024);
    let mut typed_xrefs_buf: Vec<u8> = Vec::with_capacity(512 * 1024);
    chains_buf.extend_from_slice(b"v11n eng\nby source:interleaf-library\n\n");
    typed_xrefs_buf.extend_from_slice(b"v11n eng\nby source:interleaf-library\n\n");

    let mut files_processed = 0usize;
    let mut packs_actors_tsv = String::with_capacity(8192);

    for pack in packs {
        let pack_id = pack.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if pack_id.is_empty() {
            continue;
        }
        let pack_id_low = pack_id.to_ascii_lowercase();
        let pack_by = pack.get("by").and_then(|v| v.as_str()).unwrap_or("");
        let fallback_by = if pack_by.is_empty() {
            format!("source:{pack_id}")
        } else {
            pack_by.to_string()
        };
        let is_tsk = pack_id == "tsk";

        let mut pack_buf: Vec<u8> = Vec::with_capacity(64 * 1024);
        pack_buf.extend_from_slice(format!("v11n eng\nby {fallback_by}\n\n").as_bytes());
        let mut pack_actors: BTreeSet<String> = BTreeSet::new();
        pack_actors.insert(fallback_by.to_ascii_lowercase());
        pack_actors.insert(format!("source:{pack_id_low}"));
        pack_actors.insert(format!("source:{}", pack_id_low.replace('_', "-")));
        pack_actors.insert(pack_id_low.clone());

        let mut rel_paths: Vec<String> = Vec::new();
        if let Some(p) = pack.get("path").and_then(|v| v.as_str()) {
            rel_paths.push(p.to_string());
        }
        if let Some(books) = pack.get("books").and_then(|v| v.as_obj()) {
            for (_bk, entry) in books {
                if let Some(p) = entry.get("path").and_then(|v| v.as_str()) {
                    rel_paths.push(p.to_string());
                }
            }
        }
        rel_paths.sort();

        for rel in rel_paths {
            let full = library_dir.join(&rel);
            let Ok(raw) = fs::read_to_string(&full) else { continue };
            files_processed += 1;

            let mut file_by = fallback_by.clone();
            let mut cur_ch_keys: Vec<String> = Vec::new();
            let mut cur_ref_line = String::new();
            let mut cur_block = String::new();
            let mut in_chain = false;
            let mut chain_block = String::new();

            let flush_ref = |ch_keys: &[String],
                             ref_line: &str,
                             block: &str,
                             file_by: &str,
                             pack_id: &str,
                             is_tsk: bool,
                             chapter_bufs: &mut HashMap<String, Vec<u8>>,
                             pack_buf: &mut Vec<u8>,
                             typed_xrefs_buf: &mut Vec<u8>| {
                if ch_keys.is_empty() || block.is_empty() {
                    return;
                }
                pack_buf.extend_from_slice(format!("by {file_by}\n{ref_line}\n{block}\n").as_bytes());
                for ck in ch_keys {
                    let buf = chapter_bufs.entry(ck.clone()).or_insert_with(|| {
                        let mut b = Vec::with_capacity(64 * 1024);
                        b.extend_from_slice(b"v11n eng\nby source:interleaf-library\n\n");
                        b
                    });
                    buf.extend_from_slice(
                        format!("# === pack:{pack_id} ===\nby {file_by}\n{ref_line}\n{block}\n").as_bytes(),
                    );
                }
                if !is_tsk && block.contains("xref ") {
                    let mut xlines = String::new();
                    for l in block.lines() {
                        if l.trim_start().starts_with("xref ") {
                            xlines.push_str(l);
                            xlines.push('\n');
                        }
                    }
                    if !xlines.is_empty() {
                        typed_xrefs_buf.extend_from_slice(
                            format!("# === pack:{pack_id} ===\nby {file_by}\n{ref_line}\n{xlines}\n")
                                .as_bytes(),
                        );
                    }
                }
            };

            for line in raw.lines() {
                collect_inline_actors(line, &mut pack_actors);
                let trimmed = line.trim();
                if in_chain {
                    if line.starts_with("  ") || trimmed.is_empty() {
                        chain_block.push_str(line);
                        chain_block.push('\n');
                        continue;
                    } else {
                        pack_buf.extend_from_slice(format!("by {file_by}\n{chain_block}\n").as_bytes());
                        chains_buf.extend_from_slice(
                            format!("# === pack:{pack_id} ===\nby {file_by}\n{chain_block}\n").as_bytes(),
                        );
                        chain_block.clear();
                        in_chain = false;
                    }
                }

                if !line.starts_with(' ') && !trimmed.is_empty() {
                    if let Some(rest) = trimmed.strip_prefix("by ") {
                        flush_ref(
                            &cur_ch_keys,
                            &cur_ref_line,
                            &cur_block,
                            &file_by,
                            pack_id,
                            is_tsk,
                            &mut chapter_bufs,
                            &mut pack_buf,
                            &mut typed_xrefs_buf,
                        );
                        cur_ch_keys.clear();
                        cur_block.clear();
                        file_by = rest.trim().to_string();
                        pack_actors.insert(file_by.to_ascii_lowercase());
                        continue;
                    }
                    if let Some(rest) = trimmed.strip_prefix('@') {
                        flush_ref(
                            &cur_ch_keys,
                            &cur_ref_line,
                            &cur_block,
                            &file_by,
                            pack_id,
                            is_tsk,
                            &mut chapter_bufs,
                            &mut pack_buf,
                            &mut typed_xrefs_buf,
                        );
                        cur_ch_keys.clear();
                        cur_block.clear();
                        cur_ref_line = trimmed.to_string();
                        if let Some(pr) = parse_ref(rest.trim()) {
                            if let Some(sc) = pr.chapter {
                                let ec = pr.end_chapter.unwrap_or(sc).min(sc + 10);
                                for ch in sc..=ec {
                                    cur_ch_keys.push(format!("{}.{}", pr.book, ch));
                                }
                            }
                        }
                        continue;
                    }
                    if trimmed.starts_with("chain ") {
                        flush_ref(
                            &cur_ch_keys,
                            &cur_ref_line,
                            &cur_block,
                            &file_by,
                            pack_id,
                            is_tsk,
                            &mut chapter_bufs,
                            &mut pack_buf,
                            &mut typed_xrefs_buf,
                        );
                        cur_ch_keys.clear();
                        cur_block.clear();
                        in_chain = true;
                        chain_block.clear();
                        chain_block.push_str(line);
                        chain_block.push('\n');
                        continue;
                    }
                } else if !cur_ch_keys.is_empty() {
                    cur_block.push_str(line);
                    cur_block.push('\n');
                }
            }
            if in_chain && !chain_block.is_empty() {
                pack_buf.extend_from_slice(format!("by {file_by}\n{chain_block}\n").as_bytes());
                chains_buf.extend_from_slice(
                    format!("# === pack:{pack_id} ===\nby {file_by}\n{chain_block}\n").as_bytes(),
                );
            }
            flush_ref(
                &cur_ch_keys,
                &cur_ref_line,
                &cur_block,
                &file_by,
                pack_id,
                is_tsk,
                &mut chapter_bufs,
                &mut pack_buf,
                &mut typed_xrefs_buf,
            );
        }

        fs::write(packs_dir.join(format!("{pack_id_low}.leaf")), &pack_buf)
            .map_err(|e| format!("write pack {pack_id_low}: {e}"))?;
        let actors_joined: Vec<&str> = pack_actors.iter().map(String::as_str).collect();
        packs_actors_tsv.push_str(&pack_id_low);
        packs_actors_tsv.push('\t');
        packs_actors_tsv.push_str(&actors_joined.join(","));
        packs_actors_tsv.push('\n');
    }

    let mut keys: Vec<String> = chapter_bufs.keys().cloned().collect();
    keys.sort();
    let mut ngram_words = vec![0u64; NGRAM_INDEX_U64S];
    for (idx, k) in keys.iter().enumerate() {
        let data = &chapter_bufs[k];
        fs::write(ch_dir.join(format!("{k}.leaf")), data)
            .map_err(|e| format!("write chapter {k}: {e}"))?;
        index_chapter_ngrams(data, idx, &mut ngram_words);
    }
    let mut ngrams_bytes = Vec::with_capacity(NGRAM_INDEX_BYTES);
    for w in &ngram_words {
        ngrams_bytes.extend_from_slice(&w.to_le_bytes());
    }
    fs::write(out_dir.join("ngrams7.bin"), &ngrams_bytes)
        .map_err(|e| format!("write ngrams7.bin: {e}"))?;
    fs::write(out_dir.join("packs-actors.tsv"), &packs_actors_tsv)
        .map_err(|e| format!("write packs-actors.tsv: {e}"))?;
    fs::write(gl_dir.join("chains.leaf"), &chains_buf).map_err(|e| format!("write chains: {e}"))?;
    fs::write(gl_dir.join("xrefs-typed.leaf"), &typed_xrefs_buf)
        .map_err(|e| format!("write xrefs: {e}"))?;
    fs::write(out_dir.join("chapters.list"), format!("{}\n", keys.join("\n")))
        .map_err(|e| format!("write chapters.list: {e}"))?;

    eprintln!(
        "Built {} chapter shards + {} pack files + {:.2} MiB 7-gram chapter bitset + corpus ({} verses) from {} files in {:.0} ms",
        keys.len(),
        packs.len(),
        (ngrams_bytes.len() as f64) / (1024.0 * 1024.0),
        verses.len(),
        files_processed,
        t0.elapsed().as_secs_f64() * 1000.0
    );
    Ok(())
}

struct ChapterLru {
    max_bytes: usize,
    cur_bytes: usize,
    order: VecDeque<String>,
    map: HashMap<String, (Arc<ParsedDocument>, usize, usize)>,
}

impl ChapterLru {
    fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            cur_bytes: 0,
            order: VecDeque::new(),
            map: HashMap::new(),
        }
    }

    fn get(&mut self, key: &str) -> Option<(Arc<ParsedDocument>, usize)> {
        let (doc, raw_bytes) = self.map.get(key).map(|(d, _, rb)| (Arc::clone(d), *rb))?;
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
        }
        self.order.push_back(key.to_string());
        Some((doc, raw_bytes))
    }

    fn insert(&mut self, key: String, doc: Arc<ParsedDocument>, approx_bytes: usize, raw_bytes: usize) {
        if approx_bytes > self.max_bytes / 2 {
            return;
        }
        if let Some((_, old_sz, _)) = self.map.remove(&key) {
            self.cur_bytes = self.cur_bytes.saturating_sub(old_sz);
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        while self.cur_bytes + approx_bytes > self.max_bytes {
            if let Some(oldest) = self.order.pop_front() {
                if let Some((_, sz, _)) = self.map.remove(&oldest) {
                    self.cur_bytes = self.cur_bytes.saturating_sub(sz);
                }
            } else {
                break;
            }
        }
        self.cur_bytes += approx_bytes;
        self.order.push_back(key.clone());
        self.map.insert(key, (doc, approx_bytes, raw_bytes));
    }
}

struct QueryLimiter {
    max: usize,
    active: Mutex<usize>,
    cv: Condvar,
}

struct QueryPermit<'a> {
    limiter: &'a QueryLimiter,
}

impl Drop for QueryPermit<'_> {
    fn drop(&mut self) {
        if let Ok(mut g) = self.limiter.active.lock() {
            *g = g.saturating_sub(1);
            self.limiter.cv.notify_one();
        }
    }
}

impl QueryLimiter {
    fn new(max: usize) -> Self {
        Self {
            max,
            active: Mutex::new(0),
            cv: Condvar::new(),
        }
    }

    fn acquire(&self, timeout: Duration) -> Option<QueryPermit<'_>> {
        let deadline = Instant::now() + timeout;
        let mut guard = self.active.lock().ok()?;
        while *guard >= self.max {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                return None;
            };
            let (g, res) = self.cv.wait_timeout(guard, rem).ok()?;
            guard = g;
            if res.timed_out() && *guard >= self.max {
                return None;
            }
        }
        *guard += 1;
        Some(QueryPermit { limiter: self })
    }
}

struct ServerState {
    data_dir: PathBuf,
    chapter_keys: Vec<String>,
    chapter_set: HashSet<String>,
    chapter_trigrams: Vec<u64>,
    pack_ids: Vec<String>,
    pack_actors: HashMap<String, Vec<String>>,
    packs_by_category: HashMap<String, Vec<String>>,
    has_pack_files: bool,
    total_packs: usize,
    corpus: CorpusIndex,
    empty_doc: ParsedDocument,
    chains_doc: ParsedDocument,
    chains_raw_bytes: usize,
    typed_xrefs_doc: ParsedDocument,
    typed_xrefs_raw_bytes: usize,
    lru: Mutex<ChapterLru>,
    query_limiter: QueryLimiter,
    boot_ms: u64,
}

impl ServerState {
    fn boot(data_dir: &Path) -> Result<Self, String> {
        let t0 = Instant::now();
        let tsv = fs::read_to_string(data_dir.join("corpus-bsb-strongs.tsv"))
            .map_err(|e| format!("read corpus-bsb-strongs.tsv: {e}"))?;
        let corpus = CorpusIndex::from_tsv(&tsv);
        let chains_raw = fs::read_to_string(data_dir.join("global/chains.leaf"))
            .map_err(|e| format!("read global/chains.leaf: {e}"))?;
        let chains_raw_bytes = chains_raw.len();
        let chains_doc = parse_document(&chains_raw);
        let xrefs_raw = fs::read_to_string(data_dir.join("global/xrefs-typed.leaf"))
            .map_err(|e| format!("read global/xrefs-typed.leaf: {e}"))?;
        let typed_xrefs_raw_bytes = xrefs_raw.len();
        let typed_xrefs_doc = parse_document(&xrefs_raw);
        let list_raw = fs::read_to_string(data_dir.join("chapters.list"))
            .map_err(|e| format!("read chapters.list: {e}"))?;
        let chapter_keys: Vec<String> = list_raw
            .lines()
            .filter(|l| !l.is_empty())
            .map(|s| s.to_string())
            .collect();
        let chapter_set: HashSet<String> = chapter_keys.iter().cloned().collect();
        let chapter_trigrams: Vec<u64> = fs::read(data_dir.join("ngrams7.bin"))
            .ok()
            .filter(|b| b.len() == NGRAM_INDEX_BYTES && chapter_keys.len() <= NGRAM_WORDS_PER_BUCKET * 64)
            .map(|b| {
                b.chunks_exact(8)
                    .map(|c| u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]))
                    .collect()
            })
            .unwrap_or_default();

        let mut packs_by_category: HashMap<String, Vec<String>> = HashMap::new();
        let mut pack_actors: HashMap<String, Vec<String>> = HashMap::new();
        let mut pack_ids: Vec<String> = Vec::new();
        let mut total_packs = 0usize;
        if let Ok(cat_raw) = fs::read_to_string(data_dir.join("catalog.json")) {
            if let Ok(cat_val) = parse_json(&cat_raw) {
                if let Some(packs) = cat_val.get("packs").and_then(|v| v.as_arr()) {
                    total_packs = packs.len();
                    for p in packs {
                        let id = p.get("id").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
                        let cat = p.get("category").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
                        let by = p.get("by").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
                        if !id.is_empty() {
                            pack_ids.push(id.clone());
                            let entry = pack_actors.entry(id.clone()).or_default();
                            if !by.is_empty() {
                                entry.push(by);
                            }
                            entry.push(format!("source:{id}"));
                            entry.push(format!("source:{}", id.replace('_', "-")));
                            entry.push(id.clone());
                            if !cat.is_empty() {
                                packs_by_category.entry(cat).or_default().push(id);
                            }
                        }
                    }
                }
            }
        }
        if let Ok(actors_raw) = fs::read_to_string(data_dir.join("packs-actors.tsv")) {
            for line in actors_raw.lines() {
                if let Some((pid, rest)) = line.split_once('\t') {
                    let pid_low = pid.trim().to_ascii_lowercase();
                    if pid_low.is_empty() {
                        continue;
                    }
                    let list: Vec<String> = rest
                        .split(',')
                        .map(|s| s.trim().to_ascii_lowercase())
                        .filter(|s| !s.is_empty())
                        .collect();
                    if !list.is_empty() {
                        pack_actors.insert(pid_low, list);
                    }
                }
            }
        }
        pack_ids.sort();
        pack_ids.dedup();
        let has_pack_files = data_dir.join("packs").is_dir();

        let boot_ms = t0.elapsed().as_millis() as u64;
        eprintln!(
            "Interleaf Library QL Server ({ENGINE_NAME}) booted in {boot_ms} ms — {total_packs} packs (pack_files={has_pack_files}), {} corpus verses, {} chains, {} typed xrefs, {} chapter shards, {:.2} MiB 7-gram bitset",
            corpus.verses.len(),
            chains_doc.chains.len(),
            typed_xrefs_doc.artifacts.len(),
            chapter_keys.len(),
            (chapter_trigrams.len() as f64 * 8.0) / (1024.0 * 1024.0)
        );
        Ok(Self {
            data_dir: data_dir.to_path_buf(),
            chapter_keys,
            chapter_set,
            chapter_trigrams,
            pack_ids,
            pack_actors,
            packs_by_category,
            has_pack_files,
            total_packs,
            corpus,
            empty_doc: parse_document("v11n eng\n"),
            chains_doc,
            chains_raw_bytes,
            typed_xrefs_doc,
            typed_xrefs_raw_bytes,
            lru: Mutex::new(ChapterLru::new(CHAPTER_LRU_MAX_BYTES)),
            query_limiter: QueryLimiter::new(MAX_CONCURRENT_QUERIES),
            boot_ms,
        })
    }

    fn resolve_allowed_packs(&self, packs_csv: &str, category: &str) -> Option<HashSet<String>> {
        let mut explicit: Option<HashSet<String>> = None;
        let trimmed_p = packs_csv.trim();
        if !trimmed_p.is_empty() && trimmed_p != "*" {
            let mut set = HashSet::new();
            for p in trimmed_p.split(',') {
                let s = p.trim().to_ascii_lowercase();
                if !s.is_empty() && s != "*" {
                    set.insert(s);
                }
            }
            if !set.is_empty() {
                explicit = Some(set);
            }
        }
        let cat_l = category.trim().to_ascii_lowercase();
        if !cat_l.is_empty() {
            let cat_set: HashSet<String> = self
                .packs_by_category
                .get(&cat_l)
                .map(|v| v.iter().cloned().collect())
                .unwrap_or_default();
            explicit = match explicit {
                Some(ex) => Some(ex.intersection(&cat_set).cloned().collect()),
                None => Some(cat_set),
            };
        }
        explicit
    }

    fn load_chapter(&self, ch: &str, allowed_packs: Option<&HashSet<String>>) -> Option<(Arc<ParsedDocument>, usize)> {
        if allowed_packs.is_none() {
            if let Ok(mut guard) = self.lru.lock() {
                if let Some(hit) = guard.get(ch) {
                    return Some(hit);
                }
            }
        }
        let raw = fs::read_to_string(self.data_dir.join("chapters").join(format!("{ch}.leaf"))).ok()?;
        let raw_bytes = raw.len();
        if allowed_packs.is_some() {
            let filtered = filter_leaf_blocks(&raw, allowed_packs, None, None);
            if filtered.is_empty() {
                return None;
            }
            return Some((Arc::new(parse_document(&filtered)), filtered.len()));
        }
        let approx_bytes = raw_bytes * 3;
        let doc = Arc::new(parse_document(&raw));
        if let Ok(mut guard) = self.lru.lock() {
            guard.insert(ch.to_string(), Arc::clone(&doc), approx_bytes, raw_bytes);
        }
        Some((doc, raw_bytes))
    }

    fn extract_hints(
        &self,
        where_expr: &str,
    ) -> (Vec<String>, Option<Vec<u8>>, Option<Vec<u8>>, Vec<String>) {
        let mut chapters: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut contains_needle: Option<Vec<u8>> = None;
        let mut by_prefix: Option<Vec<u8>> = None;
        let mut by_patterns: Vec<String> = Vec::new();

        for clause in split_top_level_and(where_expr) {
            let mut trimmed = clause.trim();
            while trimmed.starts_with('(') && trimmed.ends_with(')') {
                let inner = trimmed[1..trimmed.len() - 1].trim();
                if inner.is_empty() {
                    break;
                }
                trimmed = inner;
            }
            if has_top_level_or(trimmed) {
                continue;
            }
            let low = trimmed.to_ascii_lowercase();
            if let Some(rest) = low.strip_prefix("ref in ") {
                let orig_rest = trimmed[trimmed.len() - rest.len()..].trim();
                let inner = orig_rest
                    .strip_prefix('(')
                    .and_then(|s| s.strip_suffix(')'))
                    .unwrap_or(orig_rest);
                for tok in inner.split(',') {
                    let t = tok.trim().trim_matches('"').trim_matches('\'');
                    if let Some(pr) = parse_ref(t) {
                        if let Some(sc) = pr.chapter {
                            let ec = pr.end_chapter.unwrap_or(sc);
                            for c in sc..=ec {
                                let ck = format!("{}.{}", pr.book, c);
                                if self.chapter_set.contains(&ck) && seen.insert(ck.clone()) {
                                    chapters.push(ck);
                                }
                            }
                        } else if let Some(bm) = BOOKS.iter().find(|b| b.code == pr.book) {
                            for c in 1..=bm.chapters {
                                let ck = format!("{}.{}", pr.book, c);
                                if self.chapter_set.contains(&ck) && seen.insert(ck.clone()) {
                                    chapters.push(ck);
                                }
                            }
                        }
                    }
                }
            }
            if chapters.is_empty() && !low.starts_with("not ") {
                if let Some(idx) = low.find("strongs") {
                    let after = trimmed[idx + 7..].trim_start();
                    if let Some(val) = after.strip_prefix('=') {
                        let code = val.trim().trim_matches('"').trim_matches('\'').to_ascii_uppercase();
                        if !code.is_empty() && !code.contains('*') {
                            for v in &self.corpus.verses {
                                if v.strongs.iter().any(|s| s == &code) {
                                    let parts: Vec<&str> = v.ref_str.split('.').collect();
                                    if parts.len() >= 2 {
                                        let ck = format!("{}.{}", parts[0], parts[1]);
                                        if self.chapter_set.contains(&ck) && seen.insert(ck.clone()) {
                                            chapters.push(ck);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // Only extract ASCII byte prefilter for direct artifact-text `contains` clauses
            // (never `text[BSB] contains`, `verse contains`, `not contains`, or non-ASCII UTF-8).
            if contains_needle.is_none()
                && (low.starts_with("text contains ")
                    || low.starts_with("note contains ")
                    || low.starts_with("body contains "))
            {
                if let Some(pos) = low.find("contains ") {
                    let after = trimmed[pos + 9..].trim();
                    if let Some(rest) = after.strip_prefix('"') {
                        if let Some(end) = rest.find('"') {
                            let s = &rest[..end];
                            if !s.is_empty() && s.is_ascii() && !s.contains('\\') {
                                contains_needle = Some(s.to_ascii_lowercase().into_bytes());
                            }
                        }
                    }
                }
            }
            if low.starts_with("by") {
                let after = trimmed[2..].trim_start();
                if let Some(val) = after.strip_prefix('=') {
                    let pat = val.trim().trim_matches('"').trim_matches('\'').to_ascii_lowercase();
                    if !pat.is_empty() && !pat.contains(',') {
                        by_patterns.push(pat.clone());
                        let prefix = pat.split('*').next().unwrap_or("");
                        if by_prefix.is_none() && !prefix.is_empty() && prefix.is_ascii() {
                            by_prefix = Some(prefix.as_bytes().to_vec());
                        }
                    }
                }
            }
        }
        (chapters, contains_needle, by_prefix, by_patterns)
    }

    fn resolve_target_packs(
        &self,
        allowed_packs: Option<&HashSet<String>>,
        by_patterns: &[String],
    ) -> Option<Vec<String>> {
        if allowed_packs.is_none() && by_patterns.is_empty() {
            return None;
        }
        let mut matched: Vec<String> = Vec::new();
        for pid in &self.pack_ids {
            if let Some(allowed) = allowed_packs {
                if !allowed.contains(pid) {
                    continue;
                }
            }
            if !by_patterns.is_empty() {
                let actors = self.pack_actors.get(pid);
                let ok = by_patterns.iter().all(|pat| {
                    glob_match(pat, pid)
                        || actors
                            .map(|list| list.iter().any(|a| glob_match(pat, a)))
                            .unwrap_or(false)
                });
                if !ok {
                    continue;
                }
            }
            matched.push(pid.clone());
        }
        Some(matched)
    }

    fn execute_query(
        &self,
        raw_query: &str,
        packs_csv: &str,
        category: &str,
        override_limit: Option<usize>,
    ) -> ExecResult {
        let t0 = Instant::now();
        let lifted = lift_query(raw_query).unwrap_or_else(|| raw_query.to_string());
        let parsed = match parse_top_level_query(&lifted) {
            Ok(p) => p,
            Err(_) => {
                let res = evaluate_query_with_index(&lifted, &self.empty_doc, "BSB", Some(&self.corpus), false);
                return ExecResult {
                    result: res,
                    query: raw_query.to_string(),
                    mode: "packs",
                    chapters: Vec::new(),
                    packs_scanned: 0,
                    raw_bytes: 0,
                    elapsed_us: t0.elapsed().as_micros() as u64,
                };
            }
        };

        let eff_limit = override_limit.or(parsed.limit).unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let unlimited_query = strip_limit_clause(&lifted);
        let has_group_by = parsed.group_by.is_some();
        let allowed_packs = self.resolve_allowed_packs(packs_csv, category);
        let packs_scanned = allowed_packs.as_ref().map(|s| s.len()).unwrap_or(self.total_packs);
        let target = parsed.target.as_str();

        // 1. Scripture corpus queries (`verses`, `chapters`)
        // When `group by` is present, evaluate without `limit` so `render_openapi_json` aggregates
        // `groups` over the full matched set before slicing `items` to `eff_limit`.
        if target == "verses" || target == "chapters" {
            let eval_q = if has_group_by { &unlimited_query } else { &lifted };
            let mut res = evaluate_query_with_index(eval_q, &self.empty_doc, "BSB", Some(&self.corpus), false);
            res.limit = Some(eff_limit);
            if !has_group_by && res.items.len() > eff_limit {
                res.items.truncate(eff_limit);
            }
            return ExecResult {
                result: res,
                query: raw_query.to_string(),
                mode: "corpus",
                chapters: Vec::new(),
                packs_scanned: 0,
                raw_bytes: 0,
                elapsed_us: t0.elapsed().as_micros() as u64,
            };
        }

        let (hint_chapters, needle, by_prefix, by_patterns) = self.extract_hints(&parsed.where_expr);

        // 2. Global chains (pre-parsed in RAM when no pack filter)
        if target == "chains" && hint_chapters.is_empty() && allowed_packs.is_none() {
            let eval_q = if has_group_by { &unlimited_query } else { &lifted };
            let mut res = evaluate_query_with_index(eval_q, &self.chains_doc, "BSB", Some(&self.corpus), false);
            res.limit = Some(eff_limit);
            if !has_group_by && res.items.len() > eff_limit {
                res.items.truncate(eff_limit);
            }
            return ExecResult {
                result: res,
                query: raw_query.to_string(),
                mode: "global-chains",
                chapters: Vec::new(),
                packs_scanned,
                raw_bytes: self.chains_raw_bytes,
                elapsed_us: t0.elapsed().as_micros() as u64,
            };
        }

        // 3. Global typed xrefs (pre-parsed in RAM when no pack filter and not TSK parallel)
        let wants_parallel = parsed.where_expr.to_ascii_lowercase().contains("parallel");
        if target == "xrefs" && hint_chapters.is_empty() && allowed_packs.is_none() && !wants_parallel {
            let eval_q = if has_group_by { &unlimited_query } else { &lifted };
            let mut res =
                evaluate_query_with_index(eval_q, &self.typed_xrefs_doc, "BSB", Some(&self.corpus), false);
            res.limit = Some(eff_limit);
            if !has_group_by && res.items.len() > eff_limit {
                res.items.truncate(eff_limit);
            }
            return ExecResult {
                result: res,
                query: raw_query.to_string(),
                mode: "global-xrefs",
                chapters: Vec::new(),
                packs_scanned,
                raw_bytes: self.typed_xrefs_raw_bytes,
                elapsed_us: t0.elapsed().as_micros() as u64,
            };
        }

        let stop_early = !has_group_by && parsed.order_by.is_none();

        // 4. Chapter-scoped queries (cached in bounded 96 MiB LRU)
        if !hint_chapters.is_empty() {
            let mut all_items: Vec<QueryResultItem> = Vec::new();
            let mut raw_bytes = 0usize;
            let mut last_meta: Option<QueryResult> = None;

            for ch in &hint_chapters {
                if stop_early && all_items.len() >= eff_limit {
                    break;
                }
                let Some((doc, rb)) = self.load_chapter(ch, allowed_packs.as_ref()) else { continue };
                raw_bytes += rb;
                let r = evaluate_query_with_index(&unlimited_query, &doc, "BSB", Some(&self.corpus), false);
                if !r.ok {
                    return ExecResult {
                        result: r,
                        query: raw_query.to_string(),
                        mode: "chapters",
                        chapters: hint_chapters,
                        packs_scanned,
                        raw_bytes,
                        elapsed_us: t0.elapsed().as_micros() as u64,
                    };
                }
                all_items.extend(r.items);
                if last_meta.is_none() {
                    last_meta = Some(QueryResult { items: Vec::new(), ..r });
                }
            }

            let res = finalize_merged_result(
                last_meta,
                &parsed.target,
                parsed.group_by,
                parsed.order_by,
                all_items,
                eff_limit,
            );
            return ExecResult {
                result: res,
                query: raw_query.to_string(),
                mode: "chapters",
                chapters: hint_chapters,
                packs_scanned,
                raw_bytes,
                elapsed_us: t0.elapsed().as_micros() as u64,
            };
        }

        // 4b. Per-pack SSD fast path (`packs=`, `category=`, or `by = source:<author>*` without chapter hints)
        // Scans only the matching `packs/<id>.leaf` files (0 extra RAM) with lossless `@REF`-block
        // prefiltering instead of reading all 1,338 chapter shards (299 MB).
        if self.has_pack_files {
            if let Some(target_packs) = self.resolve_target_packs(allowed_packs.as_ref(), &by_patterns) {
                let mut all_items: Vec<QueryResultItem> = Vec::new();
                let mut raw_bytes = 0usize;
                let mut last_meta: Option<QueryResult> = None;
                let packs_dir = self.data_dir.join("packs");

                for pid in &target_packs {
                    if stop_early && all_items.len() >= eff_limit {
                        break;
                    }
                    let Ok(bytes) = fs::read(packs_dir.join(format!("{pid}.leaf"))) else { continue };
                    raw_bytes += bytes.len();
                    if let Some(ref nd) = needle {
                        if !contains_ascii_ci(&bytes, nd) {
                            continue;
                        }
                    }
                    if let Some(ref bp) = by_prefix {
                        if !contains_ascii_ci(&bytes, bp) {
                            continue;
                        }
                    }
                    let Ok(text) = String::from_utf8(bytes) else { continue };
                    let filtered = if needle.is_some() || by_prefix.is_some() {
                        filter_leaf_blocks(&text, None, needle.as_deref(), by_prefix.as_deref())
                    } else {
                        text
                    };
                    if filtered.is_empty() {
                        continue;
                    }
                    let doc = parse_document(&filtered);
                    let r = evaluate_query_with_index(&unlimited_query, &doc, "BSB", Some(&self.corpus), false);
                    if !r.ok {
                        return ExecResult {
                            result: r,
                            query: raw_query.to_string(),
                            mode: "packs",
                            chapters: Vec::new(),
                            packs_scanned: target_packs.len(),
                            raw_bytes,
                            elapsed_us: t0.elapsed().as_micros() as u64,
                        };
                    }
                    all_items.extend(r.items);
                    if last_meta.is_none() {
                        last_meta = Some(QueryResult { items: Vec::new(), ..r });
                    }
                }

                let res = finalize_merged_result(
                    last_meta,
                    &parsed.target,
                    parsed.group_by,
                    parsed.order_by,
                    all_items,
                    eff_limit,
                );
                return ExecResult {
                    result: res,
                    query: raw_query.to_string(),
                    mode: "packs",
                    chapters: Vec::new(),
                    packs_scanned: target_packs.len(),
                    raw_bytes,
                    elapsed_us: t0.elapsed().as_micros() as u64,
                };
            }
        }

        // 5. Unbounded whole-Bible streaming scan over local OS page-cached chapter shards,
        // accelerated by the 22.0 MiB 7-gram `[a-z ]` chapter bitset + lossless `@REF`-block prefilter.
        let mut all_items: Vec<QueryResultItem> = Vec::new();
        let mut raw_bytes = 0usize;
        let mut last_meta: Option<QueryResult> = None;
        let ch_dir = self.data_dir.join("chapters");
        let ngram_mask = needle
            .as_deref()
            .filter(|nd| nd.len() >= NGRAM_LEN && !self.chapter_trigrams.is_empty())
            .and_then(|nd| {
                let ids = needle_ngram_buckets(nd);
                intersect_ngram_chapters(&self.chapter_trigrams, &ids, self.chapter_keys.len())
            });

        for (ch_idx, ch) in self.chapter_keys.iter().enumerate() {
            if stop_early && all_items.len() >= eff_limit {
                break;
            }
            if let Some(ref mask) = ngram_mask {
                if !bitset_contains(mask, ch_idx) {
                    continue;
                }
            }
            let Ok(bytes) = fs::read(ch_dir.join(format!("{ch}.leaf"))) else { continue };
            raw_bytes += bytes.len();
            if let Some(ref nd) = needle {
                if !contains_ascii_ci(&bytes, nd) {
                    continue;
                }
            }
            if let Some(ref bp) = by_prefix {
                if !contains_ascii_ci(&bytes, bp) {
                    continue;
                }
            }
            let Ok(text) = String::from_utf8(bytes) else { continue };
            let filtered = if allowed_packs.is_some() || needle.is_some() || by_prefix.is_some() {
                filter_leaf_blocks(&text, allowed_packs.as_ref(), needle.as_deref(), by_prefix.as_deref())
            } else {
                text
            };
            if filtered.is_empty() {
                continue;
            }
            let doc = parse_document(&filtered);
            let r = evaluate_query_with_index(&unlimited_query, &doc, "BSB", Some(&self.corpus), false);
            if !r.ok {
                return ExecResult {
                    result: r,
                    query: raw_query.to_string(),
                    mode: "packs",
                    chapters: Vec::new(),
                    packs_scanned,
                    raw_bytes,
                    elapsed_us: t0.elapsed().as_micros() as u64,
                };
            }
            all_items.extend(r.items);
            if last_meta.is_none() {
                last_meta = Some(QueryResult { items: Vec::new(), ..r });
            }
        }

        let res = finalize_merged_result(
            last_meta,
            &parsed.target,
            parsed.group_by,
            parsed.order_by,
            all_items,
            eff_limit,
        );
        ExecResult {
            result: res,
            query: raw_query.to_string(),
            mode: "packs",
            chapters: Vec::new(),
            packs_scanned,
            raw_bytes,
            elapsed_us: t0.elapsed().as_micros() as u64,
        }
    }
}

struct ExecResult {
    result: QueryResult,
    query: String,
    mode: &'static str,
    chapters: Vec<String>,
    packs_scanned: usize,
    raw_bytes: usize,
    elapsed_us: u64,
}

fn strip_limit_clause(q: &str) -> String {
    let low = q.to_ascii_lowercase();
    if let Some(idx) = low.rfind(" limit ") {
        if q[idx + 7..].trim().chars().all(|c| c.is_ascii_digit()) {
            return q[..idx].to_string();
        }
    }
    q.to_string()
}

fn sort_key_for_item<'a>(item: &'a QueryResultItem, field: &str) -> &'a str {
    match field {
        "ref" => &item.ref_str,
        "by" => item.blame.as_ref().map(|b| b.by.as_str()).unwrap_or(""),
        "date" => item.date.as_deref().unwrap_or(""),
        "file" | "pack" => item.source_file.as_deref().unwrap_or(""),
        "kind" => &item.kind,
        "rel" => item.rel.as_deref().unwrap_or(""),
        "title" => &item.title,
        _ => &item.ref_str,
    }
}

fn finalize_merged_result(
    base: Option<QueryResult>,
    target: &str,
    group_by: Option<String>,
    order_by: Option<QueryOrderBy>,
    mut items: Vec<QueryResultItem>,
    eff_limit: usize,
) -> QueryResult {
    if let Some(ref ob) = order_by {
        let desc = ob.descending;
        let field = ob.field.to_ascii_lowercase();
        items.sort_by(|a, b| {
            let ka = sort_key_for_item(a, &field);
            let kb = sort_key_for_item(b, &field);
            if desc {
                kb.cmp(ka)
            } else {
                ka.cmp(kb)
            }
        });
    }
    let total_before = items.len();
    let mut out = base.unwrap_or(QueryResult {
        ok: true,
        error: None,
        hint: None,
        hint_query: None,
        target: target.to_string(),
        group_by,
        order_by,
        limit: Some(eff_limit),
        total_before_limit: total_before,
        items: Vec::new(),
    });
    out.total_before_limit = total_before;
    out.limit = Some(eff_limit);
    out.items = items;
    out
}

fn summarize_groups(items: &[QueryResultItem], group_by: Option<&str>) -> Vec<(String, usize)> {
    if group_by.is_none() {
        return Vec::new();
    }
    let mut counts: HashMap<String, usize> = HashMap::new();
    for item in items {
        let key = if item.group_key.is_empty() {
            "other".to_string()
        } else {
            item.group_key.clone()
        };
        *counts.entry(key).or_insert(0) += 1;
    }
    let mut out: Vec<(String, usize)> = counts.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

fn render_openapi_json(exec: &ExecResult) -> (u16, String) {
    let r = &exec.result;
    if !r.ok {
        let mut s = String::with_capacity(256);
        s.push_str("{\"ok\":false,\"error\":");
        push_json_escaped(&mut s, r.error.as_deref().unwrap_or("Invalid Interleaf QL query."));
        if let Some(ref h) = r.hint {
            s.push_str(",\"hint\":");
            push_json_escaped(&mut s, h);
        }
        s.push_str("}\n");
        return (400, s);
    }

    let groups = summarize_groups(&r.items, r.group_by.as_deref());
    let limit_cap = r.limit.unwrap_or(DEFAULT_LIMIT);
    let shown = &r.items[..r.items.len().min(limit_cap)];

    let mut out = String::with_capacity(4096 + shown.len() * 256);
    out.push_str("{\"ok\":true,\"target\":");
    push_json_escaped(&mut out, &r.target);
    out.push_str(",\"groupBy\":");
    push_json_opt_str(&mut out, r.group_by.as_deref());
    out.push_str(",\"orderBy\":");
    if let Some(ref ob) = r.order_by {
        out.push_str("{\"field\":");
        push_json_escaped(&mut out, &ob.field);
        out.push_str(",\"direction\":");
        push_json_escaped(&mut out, if ob.descending { "desc" } else { "asc" });
        out.push('}');
    } else {
        out.push_str("null");
    }
    out.push_str(",\"limit\":");
    if let Some(lim) = r.limit {
        push_json_usize(&mut out, lim);
    } else {
        out.push_str("null");
    }
    out.push_str(",\"total\":");
    push_json_usize(&mut out, shown.len());
    out.push_str(",\"totalBeforeLimit\":");
    push_json_usize(&mut out, r.total_before_limit);
    out.push_str(",\"count\":");
    push_json_usize(&mut out, shown.len());
    out.push_str(",\"items\":[");

    for (i, item) in shown.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"kind\":");
        push_json_escaped(&mut out, &item.kind);
        out.push_str(",\"id\":");
        push_json_escaped(&mut out, &item.id);
        out.push_str(",\"ref\":");
        push_json_escaped(&mut out, &item.ref_str);
        out.push_str(",\"toRef\":");
        push_json_opt_str(&mut out, item.to_ref.as_deref());
        out.push_str(",\"title\":");
        push_json_escaped(&mut out, &item.title);
        out.push_str(",\"snippet\":");
        push_json_escaped(&mut out, &item.snippet);
        out.push_str(",\"style\":");
        push_json_opt_str(&mut out, item.style.as_deref());
        out.push_str(",\"rel\":");
        push_json_opt_str(&mut out, item.rel.as_deref());
        out.push_str(",\"blame\":");
        if let Some(ref b) = item.blame {
            push_json_blame_pub(&mut out, b);
        } else {
            out.push_str("null");
        }
        out.push_str(",\"date\":");
        push_json_opt_str(&mut out, item.date.as_deref());
        out.push_str(",\"groupKey\":");
        push_json_escaped(&mut out, &item.group_key);
        out.push_str(",\"file\":");
        push_json_opt_str(&mut out, item.source_file.as_deref());
        out.push_str(",\"line\":");
        if let Some(ln) = item.source_line {
            push_json_usize(&mut out, ln);
        } else {
            out.push_str("null");
        }
        out.push_str(",\"sourceLine\":");
        if let Some(ln) = item.source_line {
            push_json_usize(&mut out, ln);
        } else {
            out.push_str("null");
        }
        out.push_str(",\"sourceFile\":");
        push_json_opt_str(&mut out, item.source_file.as_deref());
        out.push_str(",\"strongs\":");
        push_json_str_array(&mut out, &item.strongs);
        out.push('}');
    }

    out.push_str("],\"query\":");
    push_json_escaped(&mut out, &exec.query);
    if r.group_by.is_some() {
        out.push_str(",\"groups\":[");
        for (i, (k, cnt)) in groups.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"key\":");
            push_json_escaped(&mut out, k);
            out.push_str(",\"count\":");
            push_json_usize(&mut out, *cnt);
            out.push('}');
        }
        out.push(']');
    }
    let elapsed_ms = (exec.elapsed_us + 500) / 1000;
    out.push_str(",\"meta\":{\"engine\":");
    push_json_escaped(&mut out, ENGINE_NAME);
    out.push_str(",\"mode\":");
    push_json_escaped(&mut out, exec.mode);
    out.push_str(",\"chapters\":");
    push_json_str_array(&mut out, &exec.chapters);
    out.push_str(",\"packsScanned\":");
    push_json_usize(&mut out, exec.packs_scanned);
    out.push_str(",\"r2Reads\":0,\"rawBytesEvaluated\":");
    push_json_usize(&mut out, exec.raw_bytes);
    out.push_str(",\"elapsedMs\":");
    push_json_usize(&mut out, elapsed_ms as usize);
    out.push_str(",\"shardCache\":\"l1\",\"corpusLoaded\":true,\"limits\":{\"maxQueryLength\":512,\"maxPostBodyBytes\":98304,\"maxChaptersPerQuery\":12,\"maxPackFilesPerQuery\":12,\"maxPackIdsPerQuery\":24,\"maxRawBytesEvaluated\":8388608,\"maxLimit\":500,\"defaultLimit\":100,\"maxLexiconLimit\":100,\"defaultLexiconLimit\":25,\"maxInterlinearVerses\":176,\"getRateLimitPerMinute\":60,\"postRateLimitPerMinute\":20}}}\n");
    (200, out)
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = |c: u8| -> Option<u8> {
                    match c {
                        b'0'..=b'9' => Some(c - b'0'),
                        b'a'..=b'f' => Some(c - b'a' + 10),
                        b'A'..=b'F' => Some(c - b'A' + 10),
                        _ => None,
                    }
                };
                if let (Some(hi), Some(lo)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                    out.push((hi << 4) | lo);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

fn parse_query_params(qs: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in qs.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (percent_decode(k), percent_decode(v)),
            None => (percent_decode(pair), String::new()),
        };
        map.insert(k, v);
    }
    map
}

fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    body: &str,
    elapsed_us: u64,
    keep_alive: bool,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    };
    let conn = if keep_alive { "keep-alive" } else { "close" };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nX-Engine: {ENGINE_NAME}\r\nX-Query-Us: {elapsed_us}\r\nConnection: {conn}\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn handle_connection(mut stream: TcpStream, state: Arc<ServerState>) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let Ok(cloned) = stream.try_clone() else { return };
    let mut reader = BufReader::new(cloned);
    let mut reqs_on_conn = 0usize;

    loop {
        if reqs_on_conn > 0 {
            // Short idle timeout between keep-alive requests so idle sockets never pin pool threads.
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        }
        let mut req_line = String::new();
        match reader.read_line(&mut req_line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        reqs_on_conn += 1;
        let req_line = req_line.trim_end_matches(['\r', '\n']);
        if req_line.is_empty() {
            continue;
        }
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("/");
        let version = parts.next().unwrap_or("HTTP/1.1");

        let mut keep_alive = !version.eq_ignore_ascii_case("HTTP/1.0");
        let mut content_length: usize = 0;

        loop {
            let mut hline = String::new();
            match reader.read_line(&mut hline) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let htrimmed = hline.trim_end_matches(['\r', '\n']);
            if htrimmed.is_empty() {
                break;
            }
            if let Some((k, v)) = htrimmed.split_once(':') {
                if k.eq_ignore_ascii_case("connection") {
                    if v.trim().eq_ignore_ascii_case("close") {
                        keep_alive = false;
                    }
                } else if k.eq_ignore_ascii_case("content-length") {
                    content_length = v.trim().parse().unwrap_or(0);
                }
            }
        }
        if content_length > 0 {
            let drain = content_length.min(128 * 1024);
            let mut buf = vec![0u8; drain];
            let _ = reader.read_exact(&mut buf);
        }

        let (path, qs) = target.split_once('?').unwrap_or((target, ""));
        let params = parse_query_params(qs);

        let (status, body, elapsed_us) = if method != "GET" && method != "HEAD" {
            (405, "{\"ok\":false,\"error\":\"Method Not Allowed\"}\n".to_string(), 0)
        } else if path == "/health" {
            let b = format!(
                "{{\"ok\":true,\"engine\":\"{ENGINE_NAME}\",\"packs\":{},\"corpusVerses\":{},\"chains\":{},\"typedXrefs\":{},\"chapters\":{},\"bootMs\":{}}}\n",
                state.total_packs,
                state.corpus.verses.len(),
                state.chains_doc.chains.len(),
                state.typed_xrefs_doc.artifacts.len(),
                state.chapter_keys.len(),
                state.boot_ms
            );
            (200, b, 0)
        } else if path == "/v1/library/query" {
            let q = params
                .get("q")
                .or_else(|| params.get("query"))
                .map(|s| s.trim())
                .unwrap_or("");
            if q.is_empty() {
                (400, "{\"ok\":false,\"error\":\"Query parameter ?q= is required.\"}\n".to_string(), 0)
            } else if q.len() > MAX_QUERY_LEN {
                (400, "{\"ok\":false,\"error\":\"Query exceeds 512 characters.\"}\n".to_string(), 0)
            } else {
                match state.query_limiter.acquire(Duration::from_millis(QUERY_PERMIT_WAIT_MS)) {
                    None => (
                        503,
                        "{\"ok\":false,\"error\":\"Library QL server busy; retry or fall back to edge WASM.\"}\n"
                            .to_string(),
                        0,
                    ),
                    Some(_permit) => {
                        let packs = params.get("packs").map(|s| s.as_str()).unwrap_or("");
                        let category = params.get("category").map(|s| s.as_str()).unwrap_or("");
                        let limit = params
                            .get("limit")
                            .and_then(|s| s.parse::<usize>().ok())
                            .map(|n| n.clamp(1, MAX_LIMIT));
                        let exec = state.execute_query(q, packs, category, limit);
                        let (st, json) = render_openapi_json(&exec);
                        (st, json, exec.elapsed_us)
                    }
                }
            }
        } else if let Some(raw_ref_enc) = path.strip_prefix("/v1/library/passage/") {
            let raw_ref = percent_decode(raw_ref_enc);
            match parse_ref(raw_ref.trim()) {
                None => (
                    400,
                    format!(
                        "{{\"ok\":false,\"error\":\"Unrecognized Scripture reference '{}'.\"}}\n",
                        raw_ref.replace('"', "")
                    ),
                    0,
                ),
                Some(pr) => match state.query_limiter.acquire(Duration::from_millis(QUERY_PERMIT_WAIT_MS)) {
                    None => (
                        503,
                        "{\"ok\":false,\"error\":\"Library QL server busy; retry or fall back to edge WASM.\"}\n"
                            .to_string(),
                        0,
                    ),
                    Some(_permit) => {
                        let target_raw = params.get("target").map(|s| s.trim().to_ascii_lowercase()).unwrap_or_default();
                        let t_kw = match target_raw.as_str() {
                            "notes" | "xrefs" | "chains" | "marks" | "reads" | "artifacts" => target_raw.as_str(),
                            _ => "artifacts",
                        };
                        let by_filter = params.get("by").map(|s| s.trim()).unwrap_or("");
                        let limit = params
                            .get("limit")
                            .and_then(|s| s.parse::<usize>().ok())
                            .unwrap_or(DEFAULT_LIMIT)
                            .clamp(1, MAX_LIMIT);
                        let ql = if !by_filter.is_empty() {
                            format!("{t_kw} where ref in {} and by = {by_filter} limit {limit}", pr.canonical)
                        } else {
                            format!("{t_kw} where ref in {} limit {limit}", pr.canonical)
                        };
                        let packs = params.get("packs").map(|s| s.as_str()).unwrap_or("");
                        let category = params.get("category").map(|s| s.as_str()).unwrap_or("");
                        let exec = state.execute_query(&ql, packs, category, Some(limit));
                        let (st, json) = render_openapi_json(&exec);
                        (st, json, exec.elapsed_us)
                    }
                },
            }
        } else {
            (404, "{\"ok\":false,\"error\":\"Not Found\"}\n".to_string(), 0)
        };

        let send_body = if method == "HEAD" { "" } else { body.as_str() };
        if write_http_response(&mut stream, status, send_body, elapsed_us, keep_alive).is_err() || !keep_alive {
            return;
        }
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() >= 5 && args[1] == "--build-shards" {
        if let Err(e) = build_shards(Path::new(&args[2]), Path::new(&args[3]), Path::new(&args[4])) {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
        return;
    }

    let data_dir = PathBuf::from(env::var("INTERLEAF_DATA_DIR").unwrap_or_else(|_| "/app/data".to_string()));
    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(DEFAULT_PORT);

    let state = match ServerState::boot(&data_dir) {
        Ok(s) => Arc::new(s),
        Err(e) => {
            eprintln!("fatal: failed to boot server: {e}");
            std::process::exit(1);
        }
    };

    let addr = format!("0.0.0.0:{port}");
    let listener = TcpListener::bind(&addr).unwrap_or_else(|e| {
        eprintln!("fatal: bind {addr}: {e}");
        std::process::exit(1);
    });
    eprintln!(
        "Listening on http://{addr}/ (pool={WORKER_POOL_THREADS}, queue={MAX_QUEUED_CONNECTIONS}, max_queries={MAX_CONCURRENT_QUERIES})"
    );

    let (tx, rx) = mpsc::sync_channel::<TcpStream>(MAX_QUEUED_CONNECTIONS);
    let shared_rx = Arc::new(Mutex::new(rx));
    for _ in 0..WORKER_POOL_THREADS {
        let worker_rx = Arc::clone(&shared_rx);
        let st = Arc::clone(&state);
        thread::spawn(move || loop {
            let stream = {
                let Ok(guard) = worker_rx.lock() else { return };
                match guard.recv() {
                    Ok(s) => s,
                    Err(_) => return,
                }
            };
            handle_connection(stream, Arc::clone(&st));
        });
    }

    for incoming in listener.incoming() {
        let Ok(stream) = incoming else { continue };
        if let Err(mpsc::TrySendError::Full(mut rejected)) = tx.try_send(stream) {
            let _ = write_http_response(
                &mut rejected,
                503,
                "{\"ok\":false,\"error\":\"Library QL connection queue full.\"}\n",
                0,
                false,
            );
            continue;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_decode_and_query_params() {
        let m = parse_query_params("q=notes+where+ref+in+ROM.8&limit=25&packs=john-calvin%2Ctsk");
        assert_eq!(m.get("q").map(String::as_str), Some("notes where ref in ROM.8"));
        assert_eq!(m.get("limit").map(String::as_str), Some("25"));
        assert_eq!(m.get("packs").map(String::as_str), Some("john-calvin,tsk"));
    }

    #[test]
    fn pack_section_filter_matches_pack_and_substring() {
        let sample = "v11n eng\n\n# === pack:john-calvin ===\nby source:john-calvin\n@ROM.8.28\n  note:\n    Predestined in love.\n@ROM.8.29\n  note:\n    Unrelated sentence.\n# === pack:tsk ===\nby source:tsk\n@ROM.8.28\n  xref -> GEN.50.20\n";
        let mut allowed = HashSet::new();
        allowed.insert("john-calvin".to_string());
        let out = filter_leaf_blocks(sample, Some(&allowed), Some(b"predestined"), None);
        assert!(out.contains("john-calvin"));
        assert!(out.contains("@ROM.8.28"));
        assert!(!out.contains("@ROM.8.29"));
        assert!(!out.contains("tsk"));
        let empty = filter_leaf_blocks(sample, Some(&allowed), Some(b"missing"), None);
        assert!(empty.is_empty());
    }

    #[test]
    fn sevengram_bitset_and_glob_match() {
        let mut index = vec![0u64; NGRAM_INDEX_U64S];
        index_chapter_ngrams(b"Justified by Faith Alone through grace.", 7, &mut index);
        index_chapter_ngrams(b"In the beginning God created the heavens.", 12, &mut index);
        let mask = intersect_ngram_chapters(&index, &needle_ngram_buckets(b"faith alone"), 20).unwrap();
        assert!(bitset_contains(&mask, 7));
        assert!(!bitset_contains(&mask, 12));
        let mask_none = intersect_ngram_chapters(&index, &needle_ngram_buckets(b"ziggurat"), 20).unwrap();
        assert!(!bitset_contains(&mask_none, 7));

        assert!(glob_match("source:rashi*", "source:rashi"));
        assert!(glob_match("source:*chrysostom*", "source:john-chrysostom"));
        assert!(glob_match("source:chrysostom*", "source:chrysostom-homilies"));
        assert!(!glob_match("source:rashi*", "source:augustine"));
    }

    #[test]
    fn query_limiter_bounds_concurrency() {
        let lim = QueryLimiter::new(2);
        let p1 = lim.acquire(Duration::from_millis(50));
        let p2 = lim.acquire(Duration::from_millis(50));
        assert!(p1.is_some() && p2.is_some());
        assert!(lim.acquire(Duration::from_millis(15)).is_none());
        drop(p1);
        assert!(lim.acquire(Duration::from_millis(50)).is_some());
        drop(p2);
    }

    #[test]
    fn invalid_ql_syntax_renders_http_400() {
        let empty_doc = parse_document("v11n eng\n");
        let res = evaluate_query_with_index("notes where ===", &empty_doc, "BSB", None, false);
        assert!(!res.ok);
        let exec = ExecResult {
            result: res,
            query: "notes where ===".to_string(),
            mode: "packs",
            chapters: Vec::new(),
            packs_scanned: 0,
            raw_bytes: 0,
            elapsed_us: 100,
        };
        let (status, json) = render_openapi_json(&exec);
        assert_eq!(status, 400);
        assert!(json.contains("\"ok\":false"));
    }
}
