//! Generator REPORT.md murni-Rust (<10ms, tanpa browser) dari export-manifest.json.
//! Laporan JUJUR: fail/vacuous/dead-upstream selalu dicantumkan, bukan disembunyikan.
use serde_json::Value;

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or(&Value::Null)
}

fn as_bool(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

fn fmt_opt(v: &Value) -> String {
    match v {
        Value::Null => "-".to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn pct(spill: &Value) -> String {
    match spill.as_f64() {
        Some(f) => format!("{:.1}%", f * 100.0),
        None => "-".to_string(),
    }
}

fn viewport_row(label: &str, v: &Value) -> String {
    if v.is_null() {
        return format!("| {label} | — | — | — | — | — | — |");
    }
    let broken = get(v, "brokenImages").as_array().map(|a| a.len()).unwrap_or(0);
    let bad = get(v, "badResponses").as_array().map(|a| a.len()).unwrap_or(0);
    let errs = get(v, "consoleErrors").as_array().map(|a| a.len()).unwrap_or(0);
    let scroll_w = fmt_opt(get(v, "scrollWidth"));
    let spill = pct(get(v, "spillRate"));
    format!("| {label} | {broken} | {bad} | {errs} | {scroll_w} | {spill} |")
}

/// Render REPORT.md dari manifest. Mengembalikan verdict overall:
/// `pass` hanya bila offlineVerification.ok && (visualVerification absent atau ok).
pub fn render_report(m: &Value) -> String {
    let mut s = String::with_capacity(4096);
    let gen = fmt_opt(get(m, "generatedAt"));
    let src = get(m, "source");
    let url = fmt_opt(get(src, "url"));
    // STAGE112A: judul halaman adalah kolom TERPISAH (`source.title`) — tidak
    // pernah menjadi pengganti URL. Baris ini hanya dicetak bila manifest
    // membawa judul; manifest lama tanpa kolom itu tetap dirender seperti biasa.
    let title = match get(src, "title") {
        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
        _ => None,
    };
    let trace = fmt_opt(get(src, "trace"));
    let spec = fmt_opt(get(src, "spec"));
    let profile = fmt_opt(get(m, "profile"));
    let portable = as_bool(get(m, "portable"));
    let responsive = as_bool(get(m, "responsive"));
    let dense = fmt_opt(get(m, "denseRaster"));

    s.push_str("# ST-DIR Export Report\n\n");
    s.push_str(&format!("- Generated at: `{gen}`\n"));
    s.push_str(&format!("- Source URL: `{url}`\n"));
    if let Some(t) = title {
        s.push_str(&format!("- Title: `{t}`\n"));
    }
    s.push_str(&format!("- Trace: `{trace}`\n"));
    s.push_str(&format!("- Spec: `{spec}`\n"));
    s.push_str(&format!("- Profile: `{profile}` · portable: `{}` · responsive: `{}` · denseRaster: `{dense}`\n", portable, responsive));

    // Scene
    let scene = get(m, "scene");
    if scene.is_null() {
        s.push_str("- Scene: none\n");
    } else {
        s.push_str(&format!(
            "- Scene: `{}` (anchors={}, assetsCopied={}, fallback={})\n",
            fmt_opt(get(scene, "mode")),
            fmt_opt(get(scene, "anchors")),
            fmt_opt(get(scene, "assetsCopied")),
            fmt_opt(get(scene, "fallbackReason"))
        ));
    }
    s.push('\n');

    // Media
    let ma = get(m, "mediaAudit");
    s.push_str("## Media (5-channel lokal)\n\n");
    s.push_str(&format!(
        "- copied/referenced: **{}/{}** · missing: **{}**\n",
        fmt_opt(get(ma, "copied")),
        fmt_opt(get(ma, "referenced")),
        get(ma, "missing").as_array().map(|a| a.len()).unwrap_or(0)
    ));
    let ch = get(ma, "channels");
    s.push_str(&format!(
        "- channels: src={} poster={} canvasFrames={} svgInline={} backgroundImage={}\n",
        fmt_opt(get(ch, "src")),
        fmt_opt(get(ch, "poster")),
        fmt_opt(get(ch, "canvasFrames")),
        fmt_opt(get(ch, "svgInline")),
        fmt_opt(get(ch, "backgroundImage"))
    ));
    if let Some(missing) = get(ma, "missing").as_array() {
        for item in missing.iter().take(20) {
            s.push_str(&format!("  - missing: `{}`\n", fmt_opt(item)));
        }
    }
    let dead = get(m, "deadUpstreamMedia");
    if let Some(list) = dead.as_array() {
        if !list.is_empty() {
            s.push_str("\n### Dead upstream media (disanitasi ke placeholder transparan)\n\n");
            for d in list.iter().take(20) {
                s.push_str(&format!(
                    "- `{}` field={} — {} ({})\n",
                    fmt_opt(get(d, "nodeId")),
                    fmt_opt(get(d, "field")),
                    fmt_opt(get(d, "url")),
                    fmt_opt(get(d, "reason"))
                ));
            }
        }
    }
    let fonts = get(m, "fonts");
    s.push_str(&format!(
        "\n## Fonts\n\n- captured={} fallbacks={} families={}\n",
        fmt_opt(get(fonts, "captured")),
        fmt_opt(get(fonts, "fallbacks")),
        get(fonts, "families").as_array().map(|a| a.len()).unwrap_or(0)
    ));
    s.push('\n');

    // Post-build invariants (STAGE116) — dicetak bila manifest membawanya.
    let inv = get(m, "invariants");
    if !inv.is_null() {
        let repairs = get(inv, "repairs").as_array();
        let warnings = get(inv, "warnings").as_array();
        let dup_text = get(inv, "duplicateTextNodes").as_array().map(|a| a.len()).unwrap_or(0);
        let locked_comp = get(inv, "lockedCompensationTracks").as_array().map(|a| a.len()).unwrap_or(0);
        s.push_str("## Post-Build Invariants\n\n");
        s.push_str(&format!(
            "- repairs: **{}** · warnings: **{}** · duplicateTextNodes: **{}** · lockedCompensationTracks: **{}**\n",
            repairs.map(|a| a.len()).unwrap_or(0),
            warnings.map(|a| a.len()).unwrap_or(0),
            dup_text,
            locked_comp
        ));
        if let Some(list) = repairs {
            for item in list.iter().take(20) {
                s.push_str(&format!(
                    "  - repair `[{}]` `{}`: {}\n",
                    fmt_opt(get(item, "code")),
                    fmt_opt(get(item, "nodeId")),
                    fmt_opt(get(item, "detail"))
                ));
            }
        }
        if let Some(list) = warnings {
            for item in list.iter().take(20) {
                s.push_str(&format!(
                    "  - warning `[{}]` `{}`: {}\n",
                    fmt_opt(get(item, "code")),
                    fmt_opt(get(item, "nodeId")),
                    fmt_opt(get(item, "detail"))
                ));
            }
        }
        s.push('\n');
    }

    // Offline multi-viewport verification
    s.push_str("## Offline multi-viewport verification (`--verify-offline`, ×2 deterministik)\n\n");
    let ov = get(m, "offlineVerification");
    if ov.is_null() {
        s.push_str("_Tidak dijalankan._\n\n");
    } else {
        let ok = as_bool(get(ov, "ok"));
        let det = as_bool(get(ov, "deterministic"));
        let run1 = get(ov, "run1");
        s.push_str(&format!("- **ok={} · deterministic={}**\n\n", ok, det));
        s.push_str("| Viewport | brokenImages | badHTTP | consoleErrors | scrollWidth | spillRate |\n");
        s.push_str("| --- | --- | --- | --- | --- | --- |\n");
        s.push_str(&format!("{}\n", viewport_row("Desktop 1440", get(run1, "desktop"))));
        s.push_str(&format!("{}\n", viewport_row("Tablet 1024", get(run1, "tablet1024"))));
        s.push_str(&format!("{}\n", viewport_row("Tablet 768", get(run1, "tablet768"))));
        s.push_str(&format!("{}\n", viewport_row("Mobile 390", get(run1, "mobile390"))));
        s.push_str("\nKriteria beku: `0` broken/bad/error, `scrollWidth <= vw+2`, `spillRate < 5%`, deterministik ×2.\n\n");
        if !ok {
            s.push_str("**Residual offline:** ada broken image / bad HTTP / console error / spill ≥ 5% / scrollWidth melebihi / non-deterministik — lihat tabel di atas.\n\n");
        }
    }

    // Visual scroll contract
    s.push_str("## Visual scroll contract (`--verify-visual`, MIN_LIFT=0.25, VACUOUS_BASELINE=0.985, stability=0.995)\n\n");
    let vv = get(m, "visualVerification");
    if vv.is_null() {
        s.push_str("_Tidak dijalankan._\n\n");
    } else if as_bool(get(vv, "skipped")) {
        s.push_str(&format!(
            "**SKIPPED (bukan PASS):** {}\n\n",
            fmt_opt(get(vv, "reason"))
        ));
    } else {
        let verdict = fmt_opt(get(vv, "verdict"));
        s.push_str(&format!(
            "- **verdict={} · ok={}** (pass={}, fail={}, unverified={}, vacuous={})\n\n",
            verdict,
            as_bool(get(vv, "ok")),
            fmt_opt(get(vv, "pass")),
            fmt_opt(get(vv, "fail")),
            fmt_opt(get(vv, "unverified")),
            fmt_opt(get(vv, "vacuous"))
        ));
        let visuals = get(vv, "visuals");
        if let Some(obj) = visuals.as_object() {
            s.push_str("| Stop | Status | Score | Lift |\n| --- | --- | --- | --- |\n");
            let mut keys: Vec<&String> = obj.keys().collect();
            keys.sort();
            for k in keys {
                let v = &obj[k];
                s.push_str(&format!(
                    "| {} | {} | {} | {} |\n",
                    k,
                    fmt_opt(get(v, "status")),
                    fmt_opt(get(v, "score")),
                    fmt_opt(get(v, "lift"))
                ));
            }
            s.push('\n');
        }
        if let Some(fails) = get(vv, "fails").as_array() {
            if !fails.is_empty() {
                s.push_str("### Fail (residual jujur)\n\n");
                for f in fails {
                    s.push_str(&format!("- `{}`\n", fmt_opt(f)));
                }
                s.push('\n');
            }
        }
        if let Some(vac) = get(vv, "vacuousChecks").as_array() {
            if !vac.is_empty() {
                s.push_str("### Vacuous (referensi tidak stabil — tidak dihitung pass/fail, menghalangi PASS)\n\n");
                for f in vac {
                    s.push_str(&format!("- `{}`\n", fmt_opt(f)));
                }
                s.push('\n');
            }
        }
    }

    // Portabilitas
    s.push_str("## Portabilitas\n\n");
    if portable {
        s.push_str("- `--portable`: `vite.config.ts` tanpa path absolut host; symlink `node_modules` sementara dihapus setelah build/verify → `npm install && npm run build` jalan di mesin mana saja.\n\n");
    } else {
        s.push_str("- Non-portable (default): `vite.config.ts` bisa memuat alias absolut host; symlink `node_modules` dipertahankan.\n\n");
    }

    // Overall verdict jujur
    let offline_ok = as_bool(get(get(m, "offlineVerification"), "ok"));
    let vv_missing = get(m, "visualVerification").is_null();
    let vv_ok = as_bool(get(get(m, "visualVerification"), "ok"));
    let vv_skipped = as_bool(get(get(m, "visualVerification"), "skipped"));
    let overall = if offline_ok && (vv_missing || vv_ok) {
        if vv_missing { "PASS (offline; visual tidak dijalankan)" } else { "PASS (offline + visual full strict)" }
    } else if vv_skipped && offline_ok {
        "OFFLINE-PASS / VISUAL-UNVERIFIED (visual diminta tapi di-skip — bukan PASS penuh)"
    } else {
        "FAIL (lihat bagian residual di atas)"
    };
    s.push_str(&format!("## Overall verdict\n\n**{}**\n", overall));
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn full_pass_manifest() -> Value {
        json!({
            "generatedAt": "2026-11-24T00:00:00Z",
            "source": { "url": "https://example.test/", "trace": "/t/trace.json", "spec": null },
            "profile": "strict",
            "portable": true,
            "responsive": true,
            "denseRaster": 2,
            "scene": null,
            "mediaAudit": { "referenced": 10, "copied": 10, "missing": [], "channels": { "src": 8, "poster": 1, "canvasFrames": 1, "svgInline": 0, "backgroundImage": 0 } },
            "deadUpstreamMedia": [],
            "fonts": { "captured": 4, "fallbacks": 0, "families": ["A", "B"] },
            "hashes": { "componentSha256": "abc", "kineticsSha256": "def" },
            "built": true,
            "offlineVerification": {
                "ok": true, "deterministic": true,
                "run1": {
                    "desktop": { "brokenImages": [], "badResponses": [], "consoleErrors": [], "blockedExternal": [], "scrollWidth": 1440, "spillRate": 0.0 },
                    "tablet1024": { "brokenImages": [], "badResponses": [], "consoleErrors": [], "scrollWidth": 1024, "spillRate": 0.0 },
                    "tablet768": { "brokenImages": [], "badResponses": [], "consoleErrors": [], "scrollWidth": 768, "spillRate": 0.0 },
                    "mobile390": { "brokenImages": [], "badResponses": [], "consoleErrors": [], "scrollWidth": 390, "spillRate": 0.001 }
                },
                "run2": {}
            },
            "visualVerification": {
                "ok": true, "verdict": "pass", "pass": 42, "fail": 0, "unverified": 0, "vacuous": 0,
                "fails": [], "vacuousChecks": [],
                "visuals": {
                    "visual:0.00": { "status": "pass", "score": 0.99, "lift": 0.93 },
                    "visual:0.50": { "status": "pass", "score": 0.95, "lift": 0.72 },
                    "visual:1.00": { "status": "pass", "score": 0.98, "lift": 0.89 }
                }
            }
        })
    }

    #[test]
    fn report_full_pass_shows_pass_and_viewports() {
        let md = render_report(&full_pass_manifest());
        assert!(md.contains("PASS (offline + visual full strict)"), "{md}");
        assert!(md.contains("Desktop 1440"));
        assert!(md.contains("Mobile 390"));
        assert!(md.contains("visual:0.00"));
        assert!(md.contains("0.93"));
        assert!(md.contains("portable"));
        assert!(md.contains("copied/referenced: **10/10**"));
    }

    #[test]
    fn report_fail_is_honest() {
        let mut m = full_pass_manifest();
        m["offlineVerification"]["ok"] = json!(false);
        m["offlineVerification"]["run1"]["mobile390"]["spillRate"] = json!(0.12);
        m["offlineVerification"]["run1"]["mobile390"]["scrollWidth"] = json!(450);
        m["visualVerification"] = json!({
            "ok": false, "verdict": "fail", "pass": 36, "fail": 6, "unverified": 0, "vacuous": 5,
            "fails": ["visual:0.00", "occlusion:0.00"],
            "vacuousChecks": ["visual:0.50"],
            "visuals": { "visual:0.00": { "status": "fail", "score": 0.23, "lift": null } }
        });
        m["deadUpstreamMedia"] = json!([{ "nodeId": "elem_7", "field": "src", "url": "https://cdn.example/x.png", "reason": "HTTP 404" }]);
        m["mediaAudit"]["missing"] = json!(["/assets/media/gone.png"]);
        let md = render_report(&m);
        assert!(md.contains("FAIL"), "{md}");
        assert!(md.contains("`visual:0.00`"), "daftar fail harus ada");
        assert!(md.contains("`occlusion:0.00`"));
        assert!(md.contains("vacuous"), "vacuous harus dilaporkan");
        assert!(md.contains("`visual:0.50`"), "vacuousChecks harus ada");
        assert!(md.contains("HTTP 404"), "dead upstream harus ada");
        assert!(md.contains("gone.png"), "missing media harus ada");
        assert!(md.contains("12.0%"), "spill 0.12 harus tampil sebagai 12.0%");
        assert!(md.contains("450"), "scrollWidth 450 harus tampil");
    }

    #[test]
    fn report_skipped_visual_is_not_pass() {
        let mut m = full_pass_manifest();
        m["visualVerification"] = json!({ "ok": false, "skipped": true, "reason": "tidak ada screenshots referensi" });
        let md = render_report(&m);
        assert!(md.contains("SKIPPED"), "{md}");
        assert!(md.contains("VISUAL-UNVERIFIED"), "skipped bukan PASS: {md}");
        assert!(!md.contains("PASS (offline + visual"));
    }

    #[test]
    fn report_renders_fast() {
        let m = full_pass_manifest();
        let t = std::time::Instant::now();
        let md = render_report(&m);
        assert!(t.elapsed() < std::time::Duration::from_millis(10), "harus <10ms");
        assert!(!md.is_empty());
    }

    /// STAGE112A: baris `Source URL` wajib mencetak URL asli dari manifest
    /// (`source.url`), bukan judul halaman. Judul dicetak sebagai baris
    /// `Title` terpisah agar informasi tidak hilang dan tidak tertukar.
    #[test]
    fn report_source_url_prints_manifest_url_and_title_separately() {
        let mut m = full_pass_manifest();
        m["source"] = json!({
            "url": "https://www.polpharmabiologics.com/",
            "title": "Polpharma Biologics | Global Biosimilar Developer & Manufacturer",
            "trace": "/t/trace.json",
            "spec": null
        });
        let md = render_report(&m);
        let source_line = md.lines().find(|l| l.starts_with("- Source URL:")).expect("baris Source URL harus ada");
        assert_eq!(
            source_line,
            "- Source URL: `https://www.polpharmabiologics.com/`",
            "Source URL = URL asli dari manifest: {md}"
        );
        assert!(!source_line.contains("Polpharma Biologics"), "judul tidak boleh muncul di baris Source URL");
        let title_line = md.lines().find(|l| l.starts_with("- Title:")).expect("baris Title harus ada bila manifest membawanya");
        assert_eq!(title_line, "- Title: `Polpharma Biologics | Global Biosimilar Developer & Manufacturer`");
        // Judul TIDAK dicetak sebagai URL ketika URL kosong (jujur: '-' bukan judul).
        m["source"]["url"] = json!(null);
        let md_no_url = render_report(&m);
        let source_line = md_no_url.lines().find(|l| l.starts_with("- Source URL:")).unwrap();
        assert_eq!(source_line, "- Source URL: `-`", "tanpa URL: tampilkan '-', jangan judul");
        // Manifest lama tanpa `source.title`: tanpa baris Title, selebihnya identik.
        let legacy = full_pass_manifest();
        let md_legacy = render_report(&legacy);
        assert!(!md_legacy.contains("- Title:"), "manifest tanpa judul tidak mencetak baris Title");
        assert!(md_legacy.contains("- Source URL: `https://example.test/`"));
    }

    #[test]
    fn report_invariants_section_renders_repairs_and_warnings() {
        let legacy = full_pass_manifest();
        assert!(!render_report(&legacy).contains("## Post-Build Invariants"));

        let mut m = full_pass_manifest();
        m["invariants"] = json!({
            "repairs": [
                { "code": "I4_SETTLED_TIME_TRACK_CONFLICT", "nodeId": "elem_2", "detail": "dropped one-shot timeTrack translateY" }
            ],
            "warnings": [
                { "code": "I5_RELATIVE_MEDIA_URL", "nodeId": "elem_9", "detail": "bare relative visual.src=\"media/x.jpg\"" }
            ],
            "duplicateTextNodes": [],
            "lockedCompensationTracks": []
        });
        let md = render_report(&m);
        assert!(md.contains("## Post-Build Invariants"), "{md}");
        assert!(md.contains("repairs: **1** · warnings: **1**"), "{md}");
        assert!(md.contains("I4_SETTLED_TIME_TRACK_CONFLICT"), "{md}");
        assert!(md.contains("I5_RELATIVE_MEDIA_URL"), "{md}");
    }
}
