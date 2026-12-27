//! Thin single-source delegation to the published zero-dependency `urim-search` crate
//! (`v10-Det`, `SearchPackV3`, `#![forbid(unsafe_code)]`).
//!
//! All deterministic Scripture search scoring, dual-translation BSB+KJV indexing,
//! OpenBible/SPLADE++ WAND-Unified recall, full-canon Context Guard, Echo cross-reference
//! propagation, typo snapping, book-hint disambiguation, and QPP-NQC confidence live in
//! `https://github.com/dpshde/urim-search`.

pub use urim_search::engine::{
    content_tokens, damerau_distance, extract_book_hint, is_stopword, normalize_text,
    parse_flat_search_pack_json, parse_search_pack_json, raw_tokens, search_error_json, stem,
    BookHintResult, FlatSearchPack, ScriptureSearchEngine, ScriptureSearchHit,
    ScriptureSearchResponse, SearchPack, SearchScratch,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::CorpusVerse;

    #[test]
    fn text_primitives_match_urim_v10_det() {
        assert_eq!(stem("wept"), "weep");
        assert_eq!(stem("forgiven"), "forgiv");
        assert_eq!(stem("divided"), "divid");
        assert_eq!(stem("nothing"), "nothing");
        assert_eq!(stem("this"), "this");
        assert_eq!(damerau_distance("forgivness", "forgiveness", 2), 1);
        assert_eq!(damerau_distance("patince", "patience", 2), 1);
        assert_eq!(damerau_distance("pslam", "psalm", 1), 1);
        assert!(damerau_distance("completely", "different", 2) > 2);
    }

    #[test]
    fn book_hints_avoid_false_hijacks_and_extract_patterns() {
        assert!(extract_book_hint("mark of the beast", true, None).book_codes.is_none());
        assert!(extract_book_hint("kings of the earth rise up against the lord", true, None).book_codes.is_none());
        assert!(extract_book_hint("acts of the flesh", true, None).book_codes.is_none());
        assert!(extract_book_hint("job stress and anxiety at work", true, None).book_codes.is_none());
        assert!(extract_book_hint("job layoff and unemployment", true, None).book_codes.is_none());
        assert!(extract_book_hint("job burnout and exhaustion", true, None).book_codes.is_none());
        assert!(extract_book_hint("mark my words", true, None).book_codes.is_none());
        assert!(extract_book_hint("judges who take bribes", true, None).book_codes.is_none());
        assert!(extract_book_hint("peter denies jesus three times", true, None).book_codes.is_none());

        let job38 = extract_book_hint("job 38 where were you", true, None);
        assert_eq!(job38.book_codes.as_deref(), Some(&["JOB"][..]));
        assert_eq!(job38.chapter_hint, Some(38));

        let rom = extract_book_hint("in romans nothing can divide us", true, None);
        assert_eq!(rom.book_codes.as_deref(), Some(&["ROM"][..]));
        assert_eq!(rom.chapter_hint, None);

        let cor = extract_book_hint("first corinthians 13 love is patient", true, None);
        assert_eq!(cor.book_codes.as_deref(), Some(&["1CO"][..]));
        assert_eq!(cor.chapter_hint, Some(13));

        let trail = extract_book_hint("all things work together for good romans", true, None);
        assert_eq!(trail.book_codes.as_deref(), Some(&["ROM"][..]));

        let rev12 = extract_book_hint("What does Revelation chapter 12 mean?", true, None);
        assert_eq!(rev12.book_codes.as_deref(), Some(&["REV"][..]));
        assert_eq!(rev12.chapter_hint, Some(12));

        let psa23 = extract_book_hint("Explain the shepherd imagery (Psalm 23:1)", true, None);
        assert_eq!(psa23.book_codes.as_deref(), Some(&["PSA"][..]));
        assert_eq!(psa23.chapter_hint, Some(23));
        assert_eq!(psa23.verse_hint, Some(1));
        assert_eq!(psa23.verse_end_hint, None);

        let rom8 = extract_book_hint("What does Romans 8:28-29 teach?", true, None);
        assert_eq!(rom8.book_codes.as_deref(), Some(&["ROM"][..]));
        assert_eq!(rom8.chapter_hint, Some(8));
        assert_eq!(rom8.verse_hint, Some(28));
        assert_eq!(rom8.verse_end_hint, Some(29));
    }

    #[test]
    fn inline_bcv_context_guard_and_typo_invariants_hold() {
        let verses = vec![
            CorpusVerse {
                ref_str: "DEU.6.4".into(),
                text: "Hear, O Israel: The LORD our God, the LORD is One.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JOB.1.8".into(),
                text: "Have you considered My servant Job? He is blameless and upright, innocent of evil.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JOB.4.7".into(),
                text: "Consider now, I plead: Who, being innocent, has ever perished?".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JHN.1.1".into(),
                text: "In the beginning was the Word, and the Word was with God, and the Word was God.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "2CO.3.6".into(),
                text: "For the letter kills, but the Spirit gives life; the letter and the shepherd tend the shepherd flock.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "HEB.7.4".into(),
                text: "Consider how great this man was, to whom Abraham the patriarch gave a tenth as patriarch.".into(),
                translations: vec![],
                strongs: vec![],
                entities: vec![],
            },
        ];
        let pack_json = r#"{"v":3,"n":6,"pop":"yM3S3MjI","cg":"AADTAAAA","gold":[[3,"deity divinity"]],"topics":[["jesus",[3,140]],["deity of christ",[3,145]]]}"#;
        let pack = parse_search_pack_json(pack_json).expect("valid pack");
        let engine = ScriptureSearchEngine::build(&verses, Some(&pack));
        let mut scratch = SearchScratch::new(engine.doc_count(), engine.label_count());

        let shema = engine.search(&verses, "Explain the command (Deuteronomy 6:4)", "BSB", 5, false, &mut scratch);
        assert_eq!(shema.results[0].canonical_ref, "DEU.6.4");

        let eval_q = engine.search(&verses, "Can an innocent upright servant ever perish?", "BSB", 5, false, &mut scratch);
        assert_eq!(eval_q.results[0].canonical_ref, "JOB.1.8");
        let verbatim = engine.search(&verses, "being innocent has ever perished", "BSB", 5, false, &mut scratch);
        assert_eq!(verbatim.results[0].canonical_ref, "JOB.4.7");

        let lot = engine.search(&verses, "lottery", "BSB", 5, false, &mut scratch);
        assert!(lot.snapped.is_empty(), "lottery must not false-snap: {:?}", lot.snapped);
        let pat = engine.search(&verses, "patriarchy", "BSB", 5, false, &mut scratch);
        assert!(pat.snapped.is_empty(), "patriarchy must not false-snap: {:?}", pat.snapped);
        let shep = engine.search(&verses, "shepard", "BSB", 5, false, &mut scratch);
        assert!(shep.snapped.iter().any(|s| s.contains("shepherd")), "shepard should snap to shepherd: {:?}", shep.snapped);
    }

    #[test]
    fn parses_compact_pack_and_ranks_without_ml() {
        let verses = vec![
            CorpusVerse {
                ref_str: "GEN.3.6".into(),
                text: "When the woman saw that the tree was good for food and pleasing to the eyes, she took some of its fruit and ate it.".into(),
                translations: vec![("KJV".into(), "And when the woman saw that the tree was good for food, she took of the fruit thereof, and did eat.".into())],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "ROM.8.28".into(),
                text: "And we know that God works all things together for the good of those who love Him.".into(),
                translations: vec![("KJV".into(), "And we know that all things work together for good to them that love God.".into())],
                strongs: vec![],
                entities: vec![],
            },
            CorpusVerse {
                ref_str: "JHN.3.16".into(),
                text: "For God so loved the world that He gave His one and only Son.".into(),
                translations: vec![("KJV".into(), "For God so loved the world, that he gave his only begotten Son.".into())],
                strongs: vec![],
                entities: vec![],
            },
        ];
        let pack_json = r#"{"v":3,"n":3,"pop":"ePD/","gold":[[0,"eve appl forbidden"]],"topics":[["providence",[1,220]]],"core":[[0,"temptation fall","eve eats apple"]]}"#;
        let pack = parse_search_pack_json(pack_json).expect("valid pack");
        assert_eq!(pack.v, 3);
        assert_eq!(pack.n, 3);
        let engine = ScriptureSearchEngine::build(&verses, Some(&pack));
        let mut scratch = SearchScratch::new(engine.doc_count(), engine.label_count());

        let eve = engine.search(&verses, "eve eats apple", "BSB", 5, false, &mut scratch);
        assert!(eve.pack_loaded);
        assert_eq!(eve.results[0].canonical_ref, "GEN.3.6");

        let rom = engine.search(&verses, "in romans god redeems all things", "KJV", 5, false, &mut scratch);
        assert_eq!(rom.results[0].canonical_ref, "ROM.8.28");
        assert!(rom.results[0].text.contains("work together for good"));
        assert!(rom.confidence.is_finite());
        assert!(crate::json::parse_json(&rom.to_json()).is_ok());

        let begotten_kjv = engine.search(&verses, "begotten", "KJV", 5, false, &mut scratch);
        assert_eq!(begotten_kjv.results[0].canonical_ref, "JHN.3.16");
        let begotten_bsb = engine.search(&verses, "only begotten son", "BSB", 5, false, &mut scratch);
        assert_eq!(begotten_bsb.results[0].canonical_ref, "JHN.3.16");

        let oov = engine.search(&verses, "kubernetes terraform container", "BSB", 5, false, &mut scratch);
        assert!(eve.confidence > oov.confidence);
        assert!(eve.to_json().contains("\"confidence\":"));
    }
}
