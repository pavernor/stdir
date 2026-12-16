//! Generator REPORT.md + REPORT.html murni-Rust (<10ms untuk Markdown, tanpa
//! browser) dari export-manifest.json.
//! Laporan JUJUR: fail/vacuous/dead-upstream selalu dicantumkan, bukan disembunyikan.
//! Kedua permukaan membaca manifest yang sama dan memakai verdict yang sama.
use crate::theme::{self, Tone};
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

    // Overall verdict jujur (satu definisi untuk Markdown, HTML, dan terminal)
    let v = overall_verdict(m);
    s.push_str(&format!("## Overall verdict\n\n**{}**\n", v.md));
    s
}

/// Verdict overall: `pass` hanya bila offlineVerification.ok && (visualVerification
/// absent atau ok). Visual yang di-skip bukan PASS; sisanya FAIL.
pub struct Verdict {
    /// Teks yang dicetak ke REPORT.md.
    pub md: &'static str,
    /// Kata pendek untuk terminal dan judul HTML.
    pub short: &'static str,
    /// Penjelas satu baris untuk HTML.
    pub detail: &'static str,
    pub tone: Tone,
}

pub fn overall_verdict(m: &Value) -> Verdict {
    let offline_ok = as_bool(get(get(m, "offlineVerification"), "ok"));
    let vv_missing = get(m, "visualVerification").is_null();
    let vv_ok = as_bool(get(get(m, "visualVerification"), "ok"));
    let vv_skipped = as_bool(get(get(m, "visualVerification"), "skipped"));
    if offline_ok && (vv_missing || vv_ok) {
        if vv_missing {
            Verdict {
                md: "PASS (offline; visual tidak dijalankan)",
                short: "PASS",
                detail: "verifikasi offline lolos; verifikasi visual tidak dijalankan",
                tone: Tone::Pass,
            }
        } else {
            Verdict {
                md: "PASS (offline + visual full strict)",
                short: "PASS",
                detail: "verifikasi offline dan visual (full strict) sama-sama lolos",
                tone: Tone::Pass,
            }
        }
    } else if vv_skipped && offline_ok {
        Verdict {
            md: "OFFLINE-PASS / VISUAL-UNVERIFIED (visual diminta tapi di-skip — bukan PASS penuh)",
            short: "VISUAL UNVERIFIED",
            detail: "verifikasi offline lolos, tetapi visual di-skip — bukan PASS penuh",
            tone: Tone::Warn,
        }
    } else {
        Verdict {
            md: "FAIL (lihat bagian residual di atas)",
            short: "FAIL",
            detail: "ada verifikasi yang gagal atau belum terverifikasi — lihat bagian residual",
            tone: Tone::Fail,
        }
    }
}

// ================================================================ REPORT.html
//
// Satu berkas mandiri: font tertanam (base64), token terang/gelap terukur, tanpa
// JavaScript dan tanpa request jaringan. Urutan baca: verdict dulu, lalu bukti,
// lalu jejak audit. Warna hanya menandai status dan selalu didampingi teks.

/// Escape teks untuk konten elemen HTML. Judul halaman dan path berasal dari
/// situs lain / manifest, jadi semuanya dianggap tidak tepercaya.
fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&#39;"),
            _ => o.push(c),
        }
    }
    o
}

const DASH: &str = "<span class=\"empty\">—</span>";

/// Sel bernilai angka / teks; `null` menjadi tanda kosong.
fn cell(v: &Value) -> String {
    if v.is_null() {
        DASH.to_string()
    } else {
        esc(&fmt_opt(v))
    }
}

fn tone_name(tone: Tone) -> &'static str {
    match tone {
        Tone::Pass => "pass",
        Tone::Fail => "fail",
        Tone::Warn => "warn",
        Tone::Mute => "mute",
    }
}

/// Nada dari nilai status manifest; nilai asing diperlakukan netral.
fn tone_of(status: &str) -> &'static str {
    match status {
        "pass" | "true" => "pass",
        "fail" | "false" => "fail",
        "vacuous" | "skipped" => "warn",
        _ => "mute",
    }
}

fn chip(text: &str, tone: Option<&str>) -> String {
    match tone {
        Some(t) => format!("<span class=\"chip\" data-tone=\"{t}\">{}</span>", esc(text)),
        None => format!("<span class=\"chip chip-plain\">{}</span>", esc(text)),
    }
}

fn band(cls: &str, items: &[String]) -> String {
    let mut s = format!("<ul class=\"band {cls}\">");
    for it in items {
        s.push_str(&format!("<li>{}</li>", esc(it)));
    }
    s.push_str("</ul>\n");
    s
}

fn facts(rows: Vec<(&str, String)>) -> String {
    let mut s = String::from("<dl class=\"facts\">");
    for (k, v) in rows {
        s.push_str(&format!("<div><dt>{k}</dt><dd>{v}</dd></div>"));
    }
    s.push_str("</dl>\n");
    s
}

fn code(v: &str) -> String {
    format!("<code>{}</code>", esc(v))
}

/// `2026-11-28T08:40:05.198Z` → `2026-11-28 08:40 UTC`; bentuk lain apa adanya.
fn iso_display(v: &Value) -> String {
    if let Some(t) = v.as_str() {
        if t.len() >= 16 && t.is_char_boundary(16) && t.as_bytes()[10] == b'T' {
            return format!("{} {} UTC", &t[..10], &t[11..16]);
        }
    }
    fmt_opt(v)
}

fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let host = rest.split('/').next().unwrap_or(rest);
    if host.is_empty() {
        url.chars().take(60).collect()
    } else {
        host.to_string()
    }
}

fn safe_href(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

const VIEWPORTS: [(&str, &str); 4] = [
    ("Desktop 1440", "desktop"),
    ("Tablet 1024", "tablet1024"),
    ("Tablet 768", "tablet768"),
    ("Mobile 390", "mobile390"),
];

/// Kalimat penyebab verdict: hanya merangkum nilai manifest, tidak menambah tafsir.
fn verdict_reason(m: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    let ov = get(m, "offlineVerification");
    if ov.is_null() {
        parts.push("Verifikasi offline tidak dijalankan.".to_string());
    } else if as_bool(get(ov, "ok")) {
        parts.push("Verifikasi offline lolos.".to_string());
    } else {
        parts.push("Verifikasi offline GAGAL.".to_string());
    }
    let vv = get(m, "visualVerification");
    if vv.is_null() {
        parts.push("Verifikasi visual tidak dijalankan.".to_string());
    } else if as_bool(get(vv, "skipped")) {
        parts.push(format!(
            "Verifikasi visual di-skip: {} — bukan PASS penuh.",
            fmt_opt(get(vv, "reason"))
        ));
    } else {
        let count = |k: &str| get(vv, k).as_u64().unwrap_or(0);
        let mut seg: Vec<String> = Vec::new();
        // (kolom, frasa) — nol tidak dicetak supaya kalimat tidak berisi angka kosong.
        for (k, phrase) in [
            ("pass", "pemeriksaan lolos"),
            ("fail", "gagal"),
            ("unverified", "unverified"),
            ("vacuous", "vacuous (referensi tidak stabil)"),
        ] {
            let n = count(k);
            if n > 0 {
                seg.push(format!("{n} {phrase}"));
            }
        }
        if seg.is_empty() {
            parts.push("Verifikasi visual berjalan tanpa pemeriksaan tercatat.".to_string());
        } else {
            parts.push(format!("Verifikasi visual: {}.", seg.join(", ")));
        }
    }
    parts.join(" ")
}

fn visual_section(vv: &Value, s: &mut String) {
    s.push_str("<section class=\"sec\" id=\"visual\"><h2>Visual scroll contract</h2>\n");
    s.push_str("<p class=\"cap\"><code>--verify-visual</code> · MIN_LIFT=0.25 · VACUOUS_BASELINE=0.985 · stability=0.995</p>\n");
    if vv.is_null() {
        s.push_str("<p class=\"empty\">Tidak dijalankan.</p></section>\n");
        return;
    }
    if as_bool(get(vv, "skipped")) {
        s.push_str(&format!(
            "<p>{} <strong>SKIPPED (bukan PASS):</strong> {}</p></section>\n",
            chip("skipped", Some("warn")),
            esc(&fmt_opt(get(vv, "reason")))
        ));
        return;
    }
    s.push_str("<p class=\"chips\">");
    let verdict = fmt_opt(get(vv, "verdict"));
    s.push_str(&chip(&format!("verdict {verdict}"), Some(tone_of(&verdict))));
    s.push_str(&chip(&format!("ok {}", fmt_opt(get(vv, "ok"))), None));
    for (key, label) in [("traceConsistent", "trace consistent"), ("referenceFaithful", "reference faithful")] {
        let val = get(vv, key);
        if !val.is_null() {
            let text = fmt_opt(val);
            s.push_str(&chip(&format!("{label}: {text}"), Some(tone_of(&text))));
        }
    }
    s.push_str("</p>\n");

    if let Some(obj) = get(vv, "visuals").as_object() {
        let mut keys: Vec<&String> = obj.keys().collect();
        keys.sort();
        s.push_str("<div class=\"table-wrap\"><table>\n<caption>Skor dan lift per stop scroll, urut alfabetis.</caption>\n<thead>\n<tr><th scope=\"col\">Stop</th><th scope=\"col\">Status</th><th scope=\"col\" class=\"num\">Score</th><th scope=\"col\" class=\"num\">Lift</th></tr>\n</thead>\n<tbody>\n");
        for k in keys {
            let status = fmt_opt(get(&obj[k], "status"));
            s.push_str(&format!(
                "<tr><th scope=\"row\" class=\"mono\">{}</th><td>{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>\n",
                esc(k),
                chip(&status, Some(tone_of(&status))),
                cell(get(&obj[k], "score")),
                cell(get(&obj[k], "lift"))
            ));
        }
        s.push_str("</tbody></table></div>\n");
    }
    if let Some(fails) = get(vv, "fails").as_array() {
        if !fails.is_empty() {
            s.push_str("<h3>Fail (residual jujur)</h3>\n");
            let items: Vec<String> = fails.iter().map(fmt_opt).collect();
            s.push_str(&band("band-fail", &items));
        }
    }
    if let Some(vac) = get(vv, "vacuousChecks").as_array() {
        if !vac.is_empty() {
            s.push_str("<h3>Vacuous (referensi tidak stabil — tidak dihitung pass/fail, menghalangi PASS)</h3>\n");
            let items: Vec<String> = vac.iter().map(fmt_opt).collect();
            s.push_str(&band("band-warn", &items));
        }
    }
    s.push_str("</section>\n");
}

fn offline_table(run1: &Value, s: &mut String) {
    s.push_str("<div class=\"table-wrap\"><table>\n<caption>Run 1 dari 2. Tiga kolom pertama adalah jumlah item.</caption>\n<thead>\n<tr><th scope=\"col\">Viewport</th><th scope=\"col\" class=\"num\">brokenImages</th><th scope=\"col\" class=\"num\">badHTTP</th><th scope=\"col\" class=\"num\">consoleErrors</th><th scope=\"col\" class=\"num\">scrollWidth</th><th scope=\"col\" class=\"num\">spillRate</th></tr>\n</thead>\n<tbody>\n");
    for (label, key) in VIEWPORTS {
        let v = get(run1, key);
        if v.is_null() {
            s.push_str(&format!("<tr><th scope=\"row\">{label}</th><td colspan=\"5\">{DASH}</td></tr>\n"));
            continue;
        }
        // Hitungan > 0 pada broken/bad/error bertentangan dengan kriteria beku
        // (`0` broken/bad/error) → ditandai. scrollWidth/spillRate tidak dinilai
        // per baris: manifest tidak membawa aturan itu per viewport.
        let count_cell = |name: &str| -> String {
            let n = get(v, name).as_array().map(|a| a.len()).unwrap_or(0);
            if n > 0 {
                format!("<td class=\"num bad\">{n}</td>")
            } else {
                format!("<td class=\"num\">{n}</td>")
            }
        };
        s.push_str(&format!(
            "<tr><th scope=\"row\">{label}</th>{}{}{}<td class=\"num\">{}</td><td class=\"num\">{}</td></tr>\n",
            count_cell("brokenImages"),
            count_cell("badResponses"),
            count_cell("consoleErrors"),
            cell(get(v, "scrollWidth")),
            if get(v, "spillRate").is_null() { DASH.to_string() } else { esc(&pct(get(v, "spillRate"))) }
        ));
    }
    s.push_str("</tbody></table></div>\n");
}

fn offline_residual(run1: &Value, s: &mut String) {
    s.push_str("<h3>Residual offline</h3>\n<p>Ada broken image / bad HTTP / console error / spill ≥ 5% / scrollWidth melebihi / non-deterministik — lihat tabel di atas.</p>\n");
    for (label, key) in VIEWPORTS {
        let v = get(run1, key);
        for field in ["brokenImages", "badResponses", "consoleErrors", "blockedExternal"] {
            if let Some(items) = get(v, field).as_array() {
                if items.is_empty() {
                    continue;
                }
                s.push_str(&format!("<p class=\"cap\">{label} · {field} ({})</p>\n", items.len()));
                s.push_str("<pre>");
                for it in items.iter().take(20) {
                    s.push_str(&esc(&fmt_opt(it)));
                    s.push('\n');
                }
                s.push_str("</pre>\n");
            }
        }
    }
}

/// Render REPORT.html dari manifest (self-contained).
pub fn render_report_html(m: &Value) -> String {
    let mut s = String::with_capacity(220_000);
    let gen = fmt_opt(get(m, "generatedAt"));
    let src = get(m, "source");
    let url = fmt_opt(get(src, "url"));
    let has_url = get(src, "url").as_str().map(|u| !u.trim().is_empty()).unwrap_or(false);
    let title = match get(src, "title") {
        Value::String(t) if !t.trim().is_empty() => Some(t.trim().to_string()),
        _ => None,
    };
    let trace = fmt_opt(get(src, "trace"));
    let spec = fmt_opt(get(src, "spec"));
    let profile = fmt_opt(get(m, "profile"));
    let portable = as_bool(get(m, "portable"));
    let responsive = as_bool(get(m, "responsive"));
    let dense = fmt_opt(get(m, "denseRaster"));
    let scene = get(m, "scene");
    let v = overall_verdict(m);
    let vv = get(m, "visualVerification");
    let ov = get(m, "offlineVerification");

    s.push_str("<!doctype html>\n<html lang=\"id\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<meta name=\"color-scheme\" content=\"light dark\">\n");
    s.push_str(&format!(
        "<title>stdir report · {} · {}</title>\n",
        esc(v.short),
        esc(title.as_deref().unwrap_or(if has_url { &url } else { "export-manifest.json" }))
    ));
    s.push_str("<meta name=\"generator\" content=\"stdir report\">\n");
    // Ikon kosong: mencegah browser mencari favicon (request jaringan) — laporan harus sunyi offline.
    s.push_str("<link rel=\"icon\" href=\"data:,\">\n<style>\n");
    s.push_str(&theme::report_css());
    s.push_str("</style>\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Langsung ke isi</a>\n<div class=\"wrap\">\n");

    // Masthead: identitas + maksimal dua metadata (sumber, waktu).
    s.push_str("<header class=\"masthead\">\n<p class=\"identity\"><span class=\"brand\">stdir</span><span class=\"brand-sub\">Export report</span></p>\n<p class=\"mast-meta\">");
    if has_url {
        s.push_str(&format!("<span>{}</span>", esc(&host_of(&url))));
    }
    s.push_str(&format!(
        "<span><time datetime=\"{}\">{}</time></span>",
        esc(&gen),
        esc(&iso_display(get(m, "generatedAt")))
    ));
    s.push_str("</p>\n</header>\n<main id=\"main\">\n");

    // Judul + lede
    s.push_str(&format!("<h1 class=\"title\">{}</h1>\n", esc(title.as_deref().unwrap_or("Export report"))));
    if has_url {
        let link = if safe_href(&url) {
            format!("<a href=\"{}\" rel=\"noopener noreferrer\">{}</a>", esc(&url), esc(&url))
        } else {
            esc(&url)
        };
        s.push_str(&format!("<p class=\"lede\">Export dari {link}"));
        if profile != "-" {
            s.push_str(&format!(" dengan profil {}", code(&profile)));
        }
        s.push_str("</p>\n");
    }

    // Verdict dulu: jawaban, alasannya, lalu hitungan yang menentukan.
    s.push_str(&format!(
        "<section class=\"verdict\" data-tone=\"{}\" aria-label=\"Overall verdict\">\n<p class=\"verdict-label\">Overall verdict</p>\n<h2 class=\"verdict-value\">{}</h2>\n<p class=\"verdict-qual\">{}</p>\n<p class=\"verdict-reason\">{}</p>\n",
        tone_name(v.tone),
        esc(v.short),
        esc(v.detail),
        esc(&verdict_reason(m))
    ));
    if !vv.is_null() {
        // Hanya Fail dan Vacuous yang diberi warna: keduanya yang perlu dibaca dulu.
        s.push_str("<dl class=\"counts\">\n");
        for (label, key, tone) in [
            ("Pass", "pass", "none"),
            ("Fail", "fail", "fail"),
            ("Unverified", "unverified", "none"),
            ("Vacuous", "vacuous", "warn"),
        ] {
            s.push_str(&format!(
                "<div class=\"count\" data-tone=\"{tone}\"><dt>{label}</dt><dd>{}</dd></div>\n",
                cell(get(vv, key))
            ));
        }
        s.push_str("</dl>\n");
    }
    s.push_str("</section>\n");

    // Fakta sumber
    let mut rows: Vec<(&str, String)> = Vec::new();
    if has_url {
        let shown = if safe_href(&url) {
            format!("<a href=\"{}\" rel=\"noopener noreferrer\">{}</a>", esc(&url), esc(&url))
        } else {
            esc(&url)
        };
        rows.push(("Source URL", shown));
    }
    rows.push((
        "Profil",
        format!(
            "{} · portable: {} · responsive: {} · denseRaster: {}",
            code(&profile),
            portable,
            responsive,
            esc(&dense)
        ),
    ));
    rows.push((
        "Scene",
        if scene.is_null() {
            "none".to_string()
        } else {
            format!(
                "{} (anchors={}, assetsCopied={}, fallback={})",
                code(&fmt_opt(get(scene, "mode"))),
                esc(&fmt_opt(get(scene, "anchors"))),
                esc(&fmt_opt(get(scene, "assetsCopied"))),
                esc(&fmt_opt(get(scene, "fallbackReason")))
            )
        },
    ));
    s.push_str(&facts(rows));

    // Visual
    visual_section(vv, &mut s);

    // Offline
    s.push_str("<section class=\"sec\" id=\"offline\"><h2>Offline multi-viewport verification</h2>\n");
    s.push_str("<p class=\"cap\"><code>--verify-offline</code> · deterministik ×2 · kriteria beku: <code>0</code> broken/bad/error, <code>scrollWidth &lt;= vw+2</code>, <code>spillRate &lt; 5%</code>, deterministik ×2.</p>\n");
    if ov.is_null() {
        s.push_str("<p class=\"empty\">Tidak dijalankan.</p>\n");
    } else {
        let ok = as_bool(get(ov, "ok"));
        let det = as_bool(get(ov, "deterministic"));
        s.push_str("<p class=\"chips\">");
        s.push_str(&chip(if ok { "ok" } else { "ok: false" }, Some(if ok { "pass" } else { "fail" })));
        s.push_str(&chip(
            if det { "deterministik ×2" } else { "non-deterministik" },
            Some(if det { "pass" } else { "fail" }),
        ));
        s.push_str("</p>\n");
        offline_table(get(ov, "run1"), &mut s);
        if !ok {
            offline_residual(get(ov, "run1"), &mut s);
        }
    }
    s.push_str("</section>\n");

    // Media
    let ma = get(m, "mediaAudit");
    let ch = get(ma, "channels");
    s.push_str("<section class=\"sec\" id=\"media\"><h2>Media (5-channel lokal)</h2>\n");
    s.push_str(&facts(vec![
        ("copied / referenced", format!("{}/{}", esc(&fmt_opt(get(ma, "copied"))), esc(&fmt_opt(get(ma, "referenced"))))),
        ("missing", esc(&get(ma, "missing").as_array().map(|a| a.len()).unwrap_or(0).to_string())),
        ("src", cell(get(ch, "src"))),
        ("poster", cell(get(ch, "poster"))),
        ("canvasFrames", cell(get(ch, "canvasFrames"))),
        ("svgInline", cell(get(ch, "svgInline"))),
        ("backgroundImage", cell(get(ch, "backgroundImage"))),
    ]));
    if let Some(missing) = get(ma, "missing").as_array() {
        if !missing.is_empty() {
            let items: Vec<String> = missing.iter().take(20).map(|i| format!("missing: {}", fmt_opt(i))).collect();
            s.push_str(&band("band-fail", &items));
        }
    }
    if let Some(list) = get(m, "deadUpstreamMedia").as_array() {
        if !list.is_empty() {
            s.push_str("<h3>Dead upstream media (disanitasi ke placeholder transparan)</h3>\n");
            let items: Vec<String> = list
                .iter()
                .take(20)
                .map(|d| {
                    format!(
                        "{} field={} — {} ({})",
                        fmt_opt(get(d, "nodeId")),
                        fmt_opt(get(d, "field")),
                        fmt_opt(get(d, "url")),
                        fmt_opt(get(d, "reason"))
                    )
                })
                .collect();
            s.push_str(&band("band-warn", &items));
        }
    }
    s.push_str("</section>\n");

    // Fonts
    let fonts = get(m, "fonts");
    let families = get(fonts, "families").as_array();
    s.push_str("<section class=\"sec\" id=\"fonts\"><h2>Fonts</h2>\n");
    s.push_str(&facts(vec![
        ("captured", cell(get(fonts, "captured"))),
        ("fallbacks", cell(get(fonts, "fallbacks"))),
        ("families", esc(&families.map(|a| a.len()).unwrap_or(0).to_string())),
    ]));
    if let Some(fams) = families.filter(|f| !f.is_empty()) {
        let names: Vec<String> = fams.iter().map(fmt_opt).collect();
        s.push_str(&format!("<p>{}</p>\n", esc(&names.join(" · "))));
    }
    s.push_str("</section>\n");

    // Post-build invariants (bila manifest membawanya)
    let inv = get(m, "invariants");
    if !inv.is_null() {
        let len = |k: &str| get(inv, k).as_array().map(|a| a.len()).unwrap_or(0);
        s.push_str("<section class=\"sec\" id=\"invariants\"><h2>Post-Build Invariants</h2>\n");
        s.push_str(&facts(vec![
            ("repairs", esc(&len("repairs").to_string())),
            ("warnings", esc(&len("warnings").to_string())),
            ("duplicateTextNodes", esc(&get(inv, "duplicateTextNodes").as_array().map(|a| a.len()).unwrap_or(0).to_string())),
            ("lockedCompensationTracks", esc(&get(inv, "lockedCompensationTracks").as_array().map(|a| a.len()).unwrap_or(0).to_string())),
        ]));
        let lines = |key: &str| -> Vec<String> {
            get(inv, key)
                .as_array()
                .map(|a| {
                    a.iter()
                        .take(20)
                        .map(|item| format!("[{}] {}: {}", fmt_opt(get(item, "code")), fmt_opt(get(item, "nodeId")), fmt_opt(get(item, "detail"))))
                        .collect()
                })
                .unwrap_or_default()
        };
        let repairs = lines("repairs");
        if !repairs.is_empty() {
            s.push_str(&band("band-mute", &repairs));
        }
        let warnings = lines("warnings");
        if !warnings.is_empty() {
            s.push_str(&band("band-warn", &warnings));
        }
        s.push_str("</section>\n");
    }

    // Portabilitas
    s.push_str("<section class=\"sec\" id=\"portability\"><h2>Portabilitas</h2>\n<p>");
    if portable {
        s.push_str(&format!(
            "{}: <code>vite.config.ts</code> tanpa path absolut host; symlink <code>node_modules</code> sementara dihapus setelah build/verify → <code>npm install &amp;&amp; npm run build</code> jalan di mesin mana saja.",
            code("--portable")
        ));
    } else {
        s.push_str("Non-portable (default): <code>vite.config.ts</code> bisa memuat alias absolut host; symlink <code>node_modules</code> dipertahankan.");
    }
    s.push_str("</p></section>\n");

    // Jejak audit
    let hashes = get(m, "hashes");
    s.push_str("<section class=\"sec\" id=\"audit\"><h2>Jejak audit</h2>\n");
    s.push_str(&facts(vec![
        ("Generated at", esc(&gen)),
        ("Trace", if trace == "-" { DASH.to_string() } else { code(&trace) }),
        ("Spec", if spec == "-" { DASH.to_string() } else { code(&spec) }),
        ("built", esc(&fmt_opt(get(m, "built")))),
        ("componentSha256", cell(get(hashes, "componentSha256"))),
        ("kineticsSha256", cell(get(hashes, "kineticsSha256"))),
    ]));
    s.push_str("</section>\n</main>\n");

    // Footer + lisensi font (OFL §2: lisensi ikut setiap salinan font).
    s.push_str("<footer>\n<p>stdir report — dibuat dari <code>export-manifest.json</code>. Fail, vacuous, dan dead-upstream selalu dicantumkan.</p>\n");
    s.push_str("<details>\n<summary>Lisensi font: Geist Sans &amp; Geist Mono (SIL OFL 1.1)</summary>\n<pre>");
    s.push_str(&esc(theme::FONT_LICENSE));
    s.push_str("</pre>\n</details>\n</footer>\n</div>\n</body>\n</html>\n");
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

    // ---------------------------------------------------------- REPORT.html

    #[test]
    fn html_pass_verdict_counts_and_offline_only() {
        let html = render_report_html(&full_pass_manifest());
        assert!(html.starts_with("<!doctype html>\n<html lang=\"id\">"), "dokumen lengkap");
        assert!(html.contains("<section class=\"verdict\" data-tone=\"pass\""), "{html}");
        assert!(html.contains("<h2 class=\"verdict-value\">PASS</h2>"), "{html}");
        assert!(!html.contains("PASS (offline + visual full strict)"), "kalimat Markdown tidak dicampur ke HTML");
        assert!(html.contains("Verifikasi offline lolos. Verifikasi visual: 42 pemeriksaan lolos."), "{html}");
        // hitungan: hanya Fail & Vacuous yang diberi nada warna
        assert!(html.contains("<div class=\"count\" data-tone=\"none\"><dt>Pass</dt><dd>42</dd></div>"), "{html}");
        assert!(html.contains("<div class=\"count\" data-tone=\"fail\"><dt>Fail</dt><dd>0</dd></div>"), "{html}");
        assert!(html.contains("<div class=\"count\" data-tone=\"warn\"><dt>Vacuous</dt><dd>0</dd></div>"), "{html}");
        assert!(html.contains("<tr><th scope=\"row\">Desktop 1440</th><td class=\"num\">0</td><td class=\"num\">0</td><td class=\"num\">0</td><td class=\"num\">1440</td><td class=\"num\">0.0%</td></tr>"), "{html}");
        assert!(html.contains("<time datetime=\"2026-11-24T00:00:00Z\">2026-11-24 00:00 UTC</time>"), "{html}");

        // tanpa visual: dinyatakan tidak dijalankan, bukan dilewati diam-diam
        let mut m = full_pass_manifest();
        m["visualVerification"] = json!(null);
        let html = render_report_html(&m);
        assert!(html.contains("Verifikasi visual tidak dijalankan."), "{html}");
        assert!(html.contains("<p class=\"empty\">Tidak dijalankan.</p></section>"), "{html}");
        assert!(!html.contains("class=\"counts\""), "tanpa visual tidak ada baris hitungan");
    }

    #[test]
    fn html_fail_lists_residuals_in_severity_bands() {
        let mut m = full_pass_manifest();
        m["offlineVerification"]["ok"] = json!(false);
        m["offlineVerification"]["run1"]["mobile390"]["spillRate"] = json!(0.12);
        m["offlineVerification"]["run1"]["mobile390"]["scrollWidth"] = json!(450);
        m["offlineVerification"]["run1"]["mobile390"]["consoleErrors"] = json!(["Uncaught <TypeError>: x"]);
        m["visualVerification"] = json!({
            "ok": false, "verdict": "fail", "traceConsistent": "fail", "referenceFaithful": "fail",
            "pass": 36, "fail": 6, "unverified": 0, "vacuous": 5,
            "fails": ["visual:0.00", "occlusion:0.00"],
            "vacuousChecks": ["visual:0.50"],
            "visuals": { "visual:0.00": { "status": "fail", "score": 0.23, "lift": null } }
        });
        m["deadUpstreamMedia"] = json!([{ "nodeId": "elem_7", "field": "src", "url": "https://cdn.example/x.png", "reason": "HTTP 404" }]);
        m["mediaAudit"]["missing"] = json!(["/assets/media/gone.png"]);
        let html = render_report_html(&m);
        assert!(html.contains("<section class=\"verdict\" data-tone=\"fail\""), "{html}");
        assert!(html.contains("<h2 class=\"verdict-value\">FAIL</h2>"), "{html}");
        assert!(html.contains("Verifikasi offline GAGAL. Verifikasi visual: 36 pemeriksaan lolos, 6 gagal, 5 vacuous (referensi tidak stabil)."), "{html}");
        assert!(html.contains("<ul class=\"band band-fail\"><li>visual:0.00</li><li>occlusion:0.00</li></ul>"), "{html}");
        assert!(html.contains("<ul class=\"band band-warn\"><li>visual:0.50</li></ul>"), "{html}");
        assert!(html.contains("<li>missing: /assets/media/gone.png</li>"), "{html}");
        assert!(html.contains("<li>elem_7 field=src — https://cdn.example/x.png (HTTP 404)</li>"), "{html}");
        // status selalu punya teks, bukan warna saja
        assert!(html.contains("<span class=\"chip\" data-tone=\"fail\">verdict fail</span>"), "{html}");
        assert!(html.contains("<span class=\"chip\" data-tone=\"fail\">trace consistent: fail</span>"), "{html}");
        assert!(html.contains("<span class=\"chip\" data-tone=\"fail\">fail</span>"), "{html}");
        // lift null → tanda kosong; skor tetap angka
        assert!(html.contains("<td class=\"num\">0.23</td><td class=\"num\"><span class=\"empty\">—</span></td>"), "{html}");
        // hitungan > 0 pada broken/bad/error ditandai; residual dirinci
        assert!(html.contains("<td class=\"num bad\">1</td>"), "{html}");
        assert!(html.contains("Mobile 390 · consoleErrors (1)</p>\n<pre>Uncaught &lt;TypeError&gt;: x\n</pre>"), "{html}");
        assert!(html.contains("<td class=\"num\">450</td><td class=\"num\">12.0%</td>"), "{html}");
    }

    #[test]
    fn html_skipped_visual_is_not_pass() {
        let mut m = full_pass_manifest();
        m["visualVerification"] = json!({ "ok": false, "skipped": true, "reason": "tidak ada screenshots referensi" });
        let html = render_report_html(&m);
        assert!(html.contains("<section class=\"verdict\" data-tone=\"warn\""), "{html}");
        assert!(html.contains("<h2 class=\"verdict-value\">VISUAL UNVERIFIED</h2>"), "{html}");
        assert!(html.contains("<span class=\"chip\" data-tone=\"warn\">skipped</span> <strong>SKIPPED (bukan PASS):</strong> tidak ada screenshots referensi"), "{html}");
        assert!(!html.contains(">PASS</h2>"), "skip bukan PASS: {html}");
    }

    #[test]
    fn html_escapes_untrusted_source_fields() {
        let mut m = full_pass_manifest();
        m["source"]["title"] = json!("<script>alert(\"x\")</script> & '<b>'");
        m["source"]["url"] = json!("javascript:alert(1)");
        let html = render_report_html(&m);
        assert!(!html.contains("<script>"), "judul dari situs lain tidak boleh jadi markup: {html}");
        assert!(html.contains("<h1 class=\"title\">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;&lt;b&gt;&#39;</h1>"), "{html}");
        assert!(!html.contains("href=\"javascript:"), "skema berbahaya tidak jadi tautan: {html}");
        assert!(html.contains("<dd>javascript:alert(1)</dd>"), "{html}");
        // tidak ada skrip, tidak ada sumber daya luar
        assert!(!html.contains("<script") && !html.contains("onload="), "{html}");
        assert!(!html.contains("src=\"http") && !html.contains("<link href=\"http"), "mandiri/offline: {html}");
        assert_eq!(html.matches("data:font/woff2;base64,").count(), 2, "dua font tertanam");
        assert!(html.contains("SIL OPEN FONT LICENSE Version 1.1"), "lisensi font ikut (OFL §2)");
    }

    #[test]
    fn html_renders_fast_enough() {
        let m = full_pass_manifest();
        let t = std::time::Instant::now();
        let html = render_report_html(&m);
        assert!(t.elapsed() < std::time::Duration::from_millis(200), "harus jauh di bawah 200ms");
        assert!(html.len() > 100_000, "font base64 ikut di dalam berkas");
        assert!(html.trim_end().ends_with("</html>"));
    }

    #[test]
    fn markdown_and_html_agree_on_verdict() {
        let mut m = full_pass_manifest();
        for (visual, md_bit, tone) in [
            (json!(null), "PASS (offline; visual tidak dijalankan)", "pass"),
            (json!({ "ok": false, "skipped": true, "reason": "r" }), "OFFLINE-PASS / VISUAL-UNVERIFIED", "warn"),
            (json!({ "ok": false, "verdict": "fail", "pass": 1, "fail": 2, "unverified": 0, "vacuous": 0, "fails": [], "vacuousChecks": [] }), "FAIL (lihat bagian residual di atas)", "fail"),
        ] {
            m["visualVerification"] = visual;
            let md = render_report(&m);
            let html = render_report_html(&m);
            assert!(md.contains(&format!("**{md_bit}")), "md: {md_bit}");
            assert!(html.contains(&format!("data-tone=\"{tone}\"")), "html tone {tone}");
        }
    }

    #[test]
    fn invariants_render_in_html() {
        let mut m = full_pass_manifest();
        m["invariants"] = json!({
            "repairs": [{ "code": "I4", "nodeId": "elem_2", "detail": "dropped track" }],
            "warnings": [{ "code": "I5", "nodeId": "elem_9", "detail": "bare relative src" }],
            "duplicateTextNodes": [],
            "lockedCompensationTracks": []
        });
        let html = render_report_html(&m);
        assert!(html.contains("<section class=\"sec\" id=\"invariants\"><h2>Post-Build Invariants</h2>"), "{html}");
        assert!(html.contains("<ul class=\"band band-mute\"><li>[I4] elem_2: dropped track</li></ul>"), "{html}");
        assert!(html.contains("<ul class=\"band band-warn\"><li>[I5] elem_9: bare relative src</li></ul>"), "{html}");
    }
}
