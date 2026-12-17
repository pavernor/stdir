//! `stdir` — production CLI untuk mesin ST-DIR (TypeScript core tetap single
//! source of truth; binary ini hanya mensupervisi: resolve engine root,
//! spawn dengan process-group Unix + timeout anti-zombie, streaming output,
//! exit code terstandar, dan REPORT.md + REPORT.html jujur dari export-manifest.json).
//!
//! Tampilan: token di `theme.rs` (Geist terukur). Teks primer dibiarkan warna
//! default terminal; warna hanya menandai status dan selalu didampingi simbol/teks.
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{ArgGroup, Args, CommandFactory, FromArgMatches, Parser, Subcommand};

mod engine;
mod proc;
mod report;
mod theme;

use theme::{ColorPref, Painter, Tone};

#[derive(Parser, Debug)]
#[command(
    name = "stdir",
    version,
    about = "ST-DIR production CLI — probe, export, verify, and report from the TypeScript engine",
    long_about = None,
    styles = theme::CLAP_STYLES
)]
struct Cli {
    /// Output color mode: auto (TTY, NO_COLOR, CLICOLOR), always, or never
    #[arg(long, global = true, value_enum, default_value_t = ColorPref::Auto)]
    color: ColorPref,

    /// Explicit path to ST-DIR engine root (overrides STDIR_HOME, executable ancestor, config, and CWD)
    #[arg(long, global = true)]
    engine_dir: Option<PathBuf>,

    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, Copy, Debug, clap::ValueEnum, PartialEq, Eq)]
enum Profile {
    Strict,
    Fast,
}

impl Profile {
    fn as_str(self) -> &'static str {
        match self {
            Profile::Strict => "strict",
            Profile::Fast => "fast",
        }
    }
    /// Preset argumen probe — identik dengan PROBE_PROFILES di export-app.ts.
    fn probe_args(self) -> Vec<&'static str> {
        match self {
            Profile::Strict => vec![
                "--viewport", "1440x900",
                "--max-elements", "600",
                "--max-keyframes", "80",
                "--max-text-length", "0",
                "--dense-step", "25",
                "--time-window", "6000",
                "--time-runs", "2",
                "--interaction-discover",
            ],
            Profile::Fast => vec![
                "--viewport", "1440x900",
                "--max-elements", "300",
                "--max-keyframes", "60",
                "--max-text-length", "0",
                "--dense-step", "50",
                "--time-window", "2000",
                "--time-runs", "1",
                "--interaction-discover",
            ],
        }
    }
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Verify environment prerequisites (engine root, Node >= 20, npm/npx, Playwright/Chromium, build cache)
    Doctor {
        /// Emit machine-readable JSON output (no ANSI escapes)
        #[arg(long)]
        json: bool,
    },
    /// Probe a live URL into trace.json using a strict or fast profile
    Probe {
        /// Live URL to capture
        #[arg(long)]
        url: String,
        /// Output directory for trace.json, assets/, and screenshots/
        #[arg(long)]
        out: PathBuf,
        /// Probe preset profile (strict or fast)
        #[arg(long, value_enum, default_value_t = Profile::Strict)]
        profile: Profile,
        /// Browser channel (default: chrome; falls back to bundled Playwright Chromium if unavailable)
        #[arg(long)]
        channel: Option<String>,
        /// Hard timeout in seconds before terminating the process group
        #[arg(long)]
        timeout: Option<u64>,
    },
    /// Export a standalone React + Vite app (--url | --trace | --spec) and generate REPORT.md & REPORT.html
    #[command(group = ArgGroup::new("source").required(true).multiple(false).args(["url", "trace", "spec"]))]
    Export(ExportArgs),
    /// Re-verify an existing trace.json (uses a temporary directory when --out is omitted)
    Verify {
        /// Path to an existing probe trace.json
        #[arg(long)]
        trace: PathBuf,
        /// Optional output directory (defaults to a temporary directory cleaned up on exit)
        #[arg(long)]
        out: Option<PathBuf>,
        /// Run offline multi-viewport verification only
        #[arg(long)]
        offline_only: bool,
        /// Run scroll visual contract verification only
        #[arg(long)]
        visual_only: bool,
        /// Browser channel for visual verification (e.g. chrome; falls back to bundled Chromium)
        #[arg(long)]
        channel: Option<String>,
        /// Emit machine-readable JSON summary to stdout
        #[arg(long)]
        json: bool,
        /// Hard timeout in seconds before terminating the process group
        #[arg(long)]
        timeout: Option<u64>,
    },
    /// Render export-manifest.json into REPORT.md (and self-contained REPORT.html with --html)
    Report {
        /// Path to export-manifest.json
        #[arg(long)]
        manifest: PathBuf,
        /// Output path for REPORT.md (defaults to REPORT.md next to the manifest)
        #[arg(long)]
        out: Option<PathBuf>,
        /// Also write a self-contained REPORT.html (embedded fonts, system light/dark theme)
        #[arg(long)]
        html: bool,
    },
}

#[derive(Args, Debug)]
struct ExportArgs {
    /// Capture and export directly from a live URL
    #[arg(long)]
    url: Option<String>,
    /// Export from an existing probe trace.json
    #[arg(long)]
    trace: Option<PathBuf>,
    /// Export from an existing ST-DIR v2 stdir.json spec
    #[arg(long)]
    spec: Option<PathBuf>,
    /// Output directory for the generated standalone app and reports
    #[arg(long)]
    out: PathBuf,
    /// Probe preset profile used with --url (strict or fast)
    #[arg(long, value_enum, default_value_t = Profile::Strict)]
    profile: Profile,
    /// Automatically generate hybrid 3D/band Scene IR when canvas/GLB assets are present
    #[arg(long)]
    auto_scene: bool,
    /// Run production Vite build (dist/) after generating the app
    #[arg(long)]
    build: bool,
    /// Verify the built app offline in headless Chromium across desktop/tablet/mobile (implies --build)
    #[arg(long)]
    verify_offline: bool,
    /// Run full scroll visual contract verification against reference trace screenshots (implies --build)
    #[arg(long)]
    verify_visual: bool,
    /// Emit a portable app without host-absolute paths and remove temporary node_modules symlink
    #[arg(long)]
    portable: bool,
    /// Browser channel for probing/visual verification (e.g. chrome; falls back to bundled Chromium)
    #[arg(long)]
    channel: Option<String>,
    /// Emit machine-readable JSON summary to stdout
    #[arg(long)]
    json: bool,
    /// Hard timeout in seconds before terminating the process group
    #[arg(long)]
    timeout: Option<u64>,
}

fn engine_root_of(engine_dir: Option<&Path>) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let cfg = engine::default_config_file();
    engine::resolve_engine_dir_with_config(
        engine_dir,
        std::env::var("STDIR_HOME").ok().as_deref(),
        &exe,
        &cwd,
        cfg.as_deref(),
    )
}

/// Baca `--color` sebelum clap mencetak help/error, supaya help ikut preferensi itu.
fn pref_of_args<I: IntoIterator<Item = String>>(args: I) -> Option<ColorPref> {
    let mut args = args.into_iter();
    while let Some(a) = args.next() {
        if a == "--" {
            break;
        }
        let value = if let Some(v) = a.strip_prefix("--color=") {
            v.to_string()
        } else if a == "--color" {
            match args.next() {
                Some(v) => v,
                None => return None,
            }
        } else {
            continue;
        };
        return Some(match value.as_str() {
            "always" => ColorPref::Always,
            "never" => ColorPref::Never,
            _ => ColorPref::Auto,
        });
    }
    None
}

fn parse_cli() -> Cli {
    let mut cmd = Cli::command();
    if let Some(pref) = pref_of_args(std::env::args().skip(1)) {
        cmd = cmd.color(match pref {
            ColorPref::Always => clap::ColorChoice::Always,
            ColorPref::Never => clap::ColorChoice::Never,
            ColorPref::Auto => clap::ColorChoice::Auto,
        });
    }
    let matches = cmd.get_matches();
    Cli::from_arg_matches(&matches).unwrap_or_else(|e| e.exit())
}

fn exit_from(err: &Painter, code: i32, timed_out: bool, interrupted: bool) -> ExitCode {
    if timed_out || interrupted {
        eprintln!(
            "{} proses dihentikan (timeout={timed_out}, interrupt={interrupted}); process group dimatikan bersih",
            err.warn("!")
        );
    }
    ExitCode::from(if code < 0 { 1 } else { code as u8 })
}

fn main() -> ExitCode {
    let cli = parse_cli();
    let out = theme::painter(1, cli.color);
    let err = theme::painter(2, cli.color);
    match run(&cli, &out) {
        Ok(code) => code,
        Err(msg) => {
            eprintln!("{} {} {msg}", err.bold("stdir:"), err.bad("error:"));
            ExitCode::from(2)
        }
    }
}

fn run(cli: &Cli, p: &Painter) -> Result<ExitCode, String> {
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let root = engine_root_of(cli.engine_dir.as_deref())?;
    match &cli.command {
        Command::Doctor { json } => cmd_doctor(p, &root, *json),
        Command::Probe { url, out, profile, channel, timeout } => {
            // Absolutisasi SEBELUM ganti current_dir ke engine root.
            let out_abs = engine::absolutize(out, &cwd);
            let mut args = vec!["tsx".to_string(), "src/probe/run.ts".to_string(),
                "--url".to_string(), url.clone(), "--out".to_string(), out_abs.display().to_string()];
            for a in profile.probe_args() {
                args.push(a.to_string());
            }
            args.push("--channel".to_string());
            args.push(channel.clone().unwrap_or_else(|| "chrome".to_string()));
            let s = proc::run_supervised("npx", &args, &root, *timeout, false)
                .map_err(|e| format!("spawn npx: {e}"))?;
            Ok(exit_from(p, s.code, s.timed_out, s.interrupted))
        }
        Command::Export(a) => cmd_export(p, &root, &cwd, a),
        Command::Verify { trace, out, offline_only, visual_only, channel, json, timeout } => {
            let trace_abs = engine::absolutize(trace, &cwd);
            let (out_abs, made_temp) = match out {
                Some(o) => (engine::absolutize(o, &cwd), false),
                None => {
                    let t = std::env::temp_dir().join(format!("stdir-verify-{}", std::process::id()));
                    (t, true)
                }
            };
            let mut args = vec!["tsx".to_string(), "src/compiler/export-app.ts".to_string(),
                "--trace".to_string(), trace_abs.display().to_string(),
                "--out".to_string(), out_abs.display().to_string(), "--build".to_string()];
            if *visual_only {
                args.push("--verify-visual".to_string());
            } else if *offline_only {
                args.push("--verify-offline".to_string());
            } else {
                args.push("--verify-offline".to_string());
                args.push("--verify-visual".to_string());
            }
            if let Some(ch) = channel {
                args.push("--channel".to_string());
                args.push(ch.clone());
            }
            let s = proc::run_supervised("npx", &args, &root, *timeout, *json)
                .map_err(|e| format!("spawn npx: {e}"))?;
            let code = s.code;
            let manifest_path = out_abs.join("export-manifest.json");
            if code == 0 && manifest_path.is_file() {
                let manifest: serde_json::Value = serde_json::from_str(
                    &std::fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?,
                )
                .map_err(|e| format!("parse manifest: {e}"))?;
                if *json {
                    let mut out = serde_json::json!({
                        "ok": code == 0,
                        "exitCode": code,
                        "out": out_abs.display().to_string(),
                        "manifest": manifest,
                    });
                    if let Some(vv) = manifest.get("visualVerification") {
                        out["visualVerdict"] = vv.get("verdict").cloned().unwrap_or(serde_json::Value::Null);
                    }
                    println!("{}", serde_json::to_string_pretty(&out).unwrap());
                } else {
                    print!("{}", summary_text(p, &manifest, &out_abs, "verify", &[], made_temp));
                }
            }
            if made_temp {
                let _ = std::fs::remove_dir_all(&out_abs);
            }
            Ok(exit_from(p, code, s.timed_out, s.interrupted))
        }
        Command::Report { manifest, out, html } => {
            let manifest_abs = engine::absolutize(manifest, &cwd);
            let raw = std::fs::read_to_string(&manifest_abs)
                .map_err(|e| format!("baca manifest {}: {e}", manifest_abs.display()))?;
            let m: serde_json::Value = serde_json::from_str(&raw)
                .map_err(|e| format!("parse manifest {}: {e}", manifest_abs.display()))?;
            let md = report::render_report(&m);
            let md_path = out
                .as_ref()
                .map(|o| engine::absolutize(o, &cwd))
                .unwrap_or_else(|| manifest_abs.parent().unwrap_or(Path::new(".")).join("REPORT.md"));
            std::fs::write(&md_path, &md).map_err(|e| format!("tulis {}: {e}", md_path.display()))?;
            let mut written = vec![md_path.display().to_string()];
            if *html {
                let html_path = md_path.with_extension("html");
                std::fs::write(&html_path, report::render_report_html(&m))
                    .map_err(|e| format!("tulis {}: {e}", html_path.display()))?;
                written.push(html_path.display().to_string());
            }
            // verdict dulu, lalu baris laporan dengan tata letak yang sama seperti ringkasan
            let v = report::overall_verdict(&m);
            println!("{}  {}", p.status(v.tone, "●", v.short), p.dim(v.detail));
            println!("  {}  {}", p.dim(&format!("{:<7}", "report")), p.accent(&written.join(" · ")));
            Ok(ExitCode::SUCCESS)
        }
    }
}

struct Check {
    name: &'static str,
    pass: bool,
    detail: String,
    /// `false` = saran (cache build): tidak ikut menentukan verdict.
    required: bool,
}

/// Teks `stdir doctor`: judul, engine root, satu baris per pemeriksaan (simbol ·
/// nama sejajar · rincian redup), lalu verdict dan lingkup.
fn doctor_text(p: &Painter, engine_path: &str, checks: &[Check], ok: bool) -> String {
    let mut l: Vec<String> = Vec::new();
    l.push(p.bold("stdir doctor").to_string());
    l.push(format!(
        "{}  {}",
        p.dim("engine root"),
        if engine_path.is_empty() { "(tidak ditemukan)".to_string() } else { engine_path.to_string() }
    ));
    l.push(String::new());
    let width = checks.iter().map(|c| c.name.len()).max().unwrap_or(0);
    for c in checks {
        let (glyph, tone) = match (c.required, c.pass) {
            (true, true) => ("✓", Tone::Pass),
            (true, false) => ("✗", Tone::Fail),
            // cache build hanya saran: tidak ada = lebih lambat, bukan gagal
            (false, true) => ("✓", Tone::Pass),
            (false, false) => ("!", Tone::Warn),
        };
        l.push(format!("  {} {} {}", p.tone(tone, glyph), format!("{:<width$}", c.name), p.dim(&c.detail)));
    }
    l.push(String::new());
    let required = checks.iter().filter(|c| c.required).count();
    let passed = checks.iter().filter(|c| c.required && c.pass).count();
    l.push(p.bold(&format!(
        "{}  {passed}/{required} prasyarat lolos",
        if ok { p.status(Tone::Pass, "●", "ok") } else { p.status(Tone::Fail, "●", "not ok") }
    )));
    // STAGE127: insiden 2026-12-03 — "stdir doctor OK" dibaca sebagai bukti toolchain
    // sehat, padahal capture merekam halaman error. Doctor tidak pernah meluncurkan
    // browser; uji sesungguhnya adalah capture itu sendiri. Teks lingkup tidak boleh hilang.
    l.push(format!(
        "  {}",
        p.dim("lingkup : prasyarat lingkungan saja — capture, integritas halaman, dan fidelitas TIDAK diuji di sini (gunakan `stdir probe --url <url>`)")
    ));
    let mut out = l.join("\n");
    out.push('\n');
    out
}

fn cmd_doctor(p: &Painter, root: &Path, json: bool) -> Result<ExitCode, String> {
    let mut checks: Vec<Check> = Vec::new();

    let engine_ok = engine::is_engine_dir(root);
    let engine_path = root.display().to_string();
    checks.push(Check { name: "engine_root", pass: engine_ok, detail: engine_path.clone(), required: true });

    let node_ok = std::process::Command::new("node")
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|v| {
            let v = v.trim().trim_start_matches('v').to_string();
            let major = v.split('.').next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
            (major >= 20, v)
        })
        .unwrap_or((false, String::new()));
    checks.push(Check { name: "node>=20", pass: node_ok.0, detail: format!("v{}", node_ok.1), required: true });

    let has_npm = std::process::Command::new("npm").arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
    let has_npx = std::process::Command::new("npx").arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
    checks.push(Check { name: "npm", pass: has_npm, detail: String::new(), required: true });
    checks.push(Check { name: "npx", pass: has_npx, detail: String::new(), required: true });

    let playwright_ok = root.join("node_modules/playwright").is_dir();
    checks.push(Check { name: "playwright_cache", pass: playwright_ok, detail: if playwright_ok { "node_modules/playwright ada".into() } else { "node_modules/playwright tidak ada".into() }, required: true });

    // STAGE127: `chromium.executablePath()` hanya mengembalikan *path* yang diharapkan —
    // periksa berkasnya benar-benar ada. Sebelumnya "✓" walau biner belum pernah diunduh.
    let chromium_path = std::process::Command::new("node")
        .args(["-e", "const {chromium}=require('playwright'); process.stdout.write(chromium.executablePath() || '')"])
        .current_dir(root)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    let chromium_ok = !chromium_path.is_empty() && std::path::Path::new(&chromium_path).is_file();
    checks.push(Check { name: "chromium_executable", pass: chromium_ok, detail: chromium_path, required: true });

    let vite_bin = if cfg!(windows) { "vite.cmd" } else { "vite" };
    let pg_vite = root.join("playground/node_modules/.bin").join(vite_bin).exists();
    let demo_vite = root.join("playground-demo/node_modules/.bin").join(vite_bin).exists();
    let cache_ok = pg_vite || demo_vite;
    let cache_detail = if pg_vite {
        "playground/node_modules".into()
    } else if demo_vite {
        "playground-demo/node_modules (legacy fallback)".into()
    } else {
        "not installed — first --build will run npm install (slower)".into()
    };
    checks.push(Check { name: "build_cache", pass: cache_ok, detail: cache_detail, required: false });

    let ok = checks.iter().filter(|c| c.required).all(|c| c.pass);
    if json {
        let obj = serde_json::json!({
            "ok": ok,
            // STAGE127: "ok" di sini = prasyarat lingkungan saja; bukan bukti capture berhasil.
            "scope": "environment-prerequisites-only",
            "captureTested": false,
            "engineRoot": engine_path,
            "checks": checks.iter().map(|c| serde_json::json!({"name": c.name, "ok": c.pass, "detail": c.detail})).collect::<Vec<_>>(),
        });
        println!("{}", serde_json::to_string_pretty(&obj).unwrap());
    } else {
        print!("{}", doctor_text(p, &engine_path, &checks, ok));
    }
    Ok(ExitCode::from(if ok { 0 } else { 1 }))
}

/// Tulis REPORT.md + REPORT.html ke `dir`; kembalikan path yang benar-benar tertulis.
fn write_reports(m: &serde_json::Value, dir: &Path) -> Vec<PathBuf> {
    let mut written = Vec::new();
    if std::fs::write(dir.join("REPORT.md"), report::render_report(m)).is_ok() {
        written.push(dir.join("REPORT.md"));
    }
    if std::fs::write(dir.join("REPORT.html"), report::render_report_html(m)).is_ok() {
        written.push(dir.join("REPORT.html"));
    }
    written
}

/// Ringkasan terminal: verdict dulu, lalu bukti yang menentukan, lalu path.
/// Mode tanpa warna tetap terbaca karena tiap status membawa teksnya sendiri.
fn summary_text(
    p: &Painter,
    m: &serde_json::Value,
    out: &Path,
    cmd: &str,
    reports: &[PathBuf],
    temp: bool,
) -> String {
    let get = |k: &str| m.get(k).cloned().unwrap_or(serde_json::Value::Null);
    let v = report::overall_verdict(m);
    let mut l: Vec<String> = Vec::new();
    l.push(format!(
        "{}  {}  {}{}",
        p.status(v.tone, "●", v.short),
        p.dim(cmd),
        p.bold(&out.display().to_string()),
        if temp { format!("  {}", p.dim("(direktori sementara)")) } else { String::new() }
    ));

    // Kolom: label (7) · status (10) · rincian. Padding diberikan SEBELUM pewarnaan
    // supaya kolom tetap sejajar saat escape disisipkan.
    let row = |label: &str, tone: Option<Tone>, status: &str, detail: String, detail_tone: Option<Tone>| {
        let status = format!("{:<10}", status);
        let status = match tone {
            Some(t) => p.tone(t, &status),
            None => p.dim(&status),
        };
        let detail = match detail_tone {
            Some(t) => p.tone(t, &detail),
            None => p.dim(&detail),
        };
        format!("  {}  {}{}", p.dim(&format!("{:<7}", label)), status, detail)
    };

    let vv = get("visualVerification");
    if vv.is_null() {
        l.push(row("visual", Some(Tone::Mute), "—", "tidak dijalankan".to_string(), None));
    } else if vv.get("skipped").and_then(|b| b.as_bool()).unwrap_or(false) {
        l.push(row(
            "visual",
            Some(Tone::Warn),
            "skipped",
            format!("bukan PASS — {}", vv.get("reason").and_then(|r| r.as_str()).unwrap_or("-")),
            None,
        ));
    } else {
        let verdict = vv.get("verdict").and_then(|s| s.as_str()).unwrap_or("-").to_string();
        let n = |k: &str| vv.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
        l.push(row(
            "visual",
            Some(v.tone),
            &verdict,
            format!(
                "pass {} · fail {} · unverified {} · vacuous {}",
                n("pass"),
                n("fail"),
                n("unverified"),
                n("vacuous")
            ),
            None,
        ));
    }

    let ov = get("offlineVerification");
    if ov.is_null() {
        l.push(row("offline", Some(Tone::Mute), "—", "tidak dijalankan".to_string(), None));
    } else {
        let ok = ov.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
        let det = ov.get("deterministic").and_then(|b| b.as_bool()).unwrap_or(false);
        l.push(row(
            "offline",
            Some(if ok { Tone::Pass } else { Tone::Fail }),
            if ok { "ok" } else { "fail" },
            if det { "deterministik ×2".to_string() } else { "non-deterministik".to_string() },
            Some(if det { Tone::Pass } else { Tone::Fail }),
        ));
    }

    let ma = get("mediaAudit");
    let copied = ma.get("copied").and_then(|x| x.as_u64()).unwrap_or(0);
    let referenced = ma.get("referenced").and_then(|x| x.as_u64()).unwrap_or(0);
    let missing = ma.get("missing").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
    l.push(row(
        "media",
        Some(if missing > 0 { Tone::Warn } else { Tone::Pass }),
        &format!("{copied}/{referenced}"),
        if missing > 0 { format!("disalin · missing {missing}") } else { "disalin · tanpa missing".to_string() },
        None,
    ));

    if let Some(first) = reports.first() {
        let names: Vec<String> = reports
            .iter()
            .filter_map(|r| r.file_name().map(|n| n.to_string_lossy().to_string()))
            .collect();
        let parent = first.parent().map(|d| d.display().to_string()).unwrap_or_default();
        // nama berkas laporan diberi aksen: itu yang bisa dibuka
        l.push(format!(
            "  {}  {}{}",
            p.dim(&format!("{:<7}", "report")),
            p.dim(&format!("{parent}/")),
            p.accent(&names.join(" · "))
        ));
    }
    let mut out = l.join("\n");
    out.push('\n');
    out
}

fn cmd_export(p: &Painter, root: &Path, cwd: &Path, a: &ExportArgs) -> Result<ExitCode, String> {
    // Absolutisasi semua path argumen user SEBELUM current_dir ke engine root.
    let out_abs = engine::absolutize(&a.out, cwd);
    let mut args = vec!["tsx".to_string(), "src/compiler/export-app.ts".to_string(), "--out".to_string(), out_abs.display().to_string()];
    if let Some(u) = &a.url {
        args.push("--url".to_string());
        args.push(u.clone());
    }
    if let Some(t) = &a.trace {
        args.push("--trace".to_string());
        args.push(engine::absolutize(t, cwd).display().to_string());
    }
    if let Some(sp) = &a.spec {
        args.push("--spec".to_string());
        args.push(engine::absolutize(sp, cwd).display().to_string());
    }
    args.push("--profile".to_string());
    args.push(a.profile.as_str().to_string());
    if a.auto_scene { args.push("--auto-scene".to_string()); }
    if a.build { args.push("--build".to_string()); }
    if a.verify_offline { args.push("--verify-offline".to_string()); }
    if a.verify_visual { args.push("--verify-visual".to_string()); }
    if a.portable { args.push("--portable".to_string()); }
    if let Some(ch) = &a.channel {
        args.push("--channel".to_string());
        args.push(ch.clone());
    }
    let s = proc::run_supervised("npx", &args, root, a.timeout, a.json)
        .map_err(|e| format!("spawn npx: {e}"))?;
    let code = s.code;

    // REPORT.md + REPORT.html otomatis dari manifest (jujur).
    let manifest_path = out_abs.join("export-manifest.json");
    if manifest_path.is_file() {
        let raw = std::fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
        if let Ok(m) = serde_json::from_str::<serde_json::Value>(&raw) {
            let report_paths = write_reports(&m, &out_abs);
            if a.json {
                let report_path = out_abs.join("REPORT.md");
                let html_path = out_abs.join("REPORT.html");
                let out = serde_json::json!({
                    "ok": code == 0,
                    "exitCode": code,
                    "timedOut": s.timed_out,
                    "out": out_abs.display().to_string(),
                    "report": report_path.display().to_string(),
                    "reportHtml": html_path.display().to_string(),
                    "manifest": m,
                });
                println!("{}", serde_json::to_string_pretty(&out).unwrap());
            } else {
                print!("{}", summary_text(p, &m, &out_abs, "export", &report_paths, false));
            }
        }
    } else if a.json {
        println!("{}", serde_json::to_string_pretty(&serde_json::json!({
            "ok": false, "exitCode": code, "timedOut": s.timed_out, "out": out_abs.display().to_string(),
            "error": "export-manifest.json tidak ditemukan"
        })).unwrap());
    }
    Ok(exit_from(p, code, s.timed_out, s.interrupted))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_parses_all_five_subcommands() {
        let c = Cli::try_parse_from(["stdir", "doctor", "--json"]).unwrap();
        assert!(matches!(c.command, Command::Doctor { json: true }));
        assert_eq!(c.color, ColorPref::Auto, "--color default auto");
        let c = Cli::try_parse_from(["stdir", "probe", "--url", "https://x.test", "--out", "o", "--profile", "fast", "--timeout", "60"]).unwrap();
        match c.command {
            Command::Probe { url, profile, timeout, .. } => {
                assert_eq!(url, "https://x.test");
                assert_eq!(profile, Profile::Fast);
                assert_eq!(timeout, Some(60));
            }
            _ => panic!("harus Probe"),
        }
        let c = Cli::try_parse_from(["stdir", "export", "--trace", "t.json", "--out", "o", "--build", "--verify-offline", "--verify-visual", "--portable", "--json"]).unwrap();
        match c.command {
            Command::Export(a) => {
                assert!(a.build && a.verify_offline && a.verify_visual && a.portable && a.json);
                assert!(a.url.is_none() && a.trace.is_some() && a.spec.is_none());
            }
            _ => panic!("harus Export"),
        }
        let c = Cli::try_parse_from(["stdir", "verify", "--trace", "t.json", "--visual-only"]).unwrap();
        assert!(matches!(c.command, Command::Verify { visual_only: true, .. }));
        let c = Cli::try_parse_from(["stdir", "report", "--manifest", "m.json"]).unwrap();
        assert!(matches!(c.command, Command::Report { html: false, out: None, .. }));
        let c = Cli::try_parse_from(["stdir", "report", "--manifest", "m.json", "--html"]).unwrap();
        assert!(matches!(c.command, Command::Report { html: true, out: None, .. }));
    }

    #[test]
    fn color_flag_is_global_and_pre_scanned() {
        // global: boleh muncul setelah subcommand
        let c = Cli::try_parse_from(["stdir", "doctor", "--color", "never"]).unwrap();
        assert_eq!(c.color, ColorPref::Never);
        let c = Cli::try_parse_from(["stdir", "--color=always", "doctor"]).unwrap();
        assert_eq!(c.color, ColorPref::Always);
        assert!(Cli::try_parse_from(["stdir", "--color", "sometimes", "doctor"]).is_err());
        // pra-pindai argv untuk pewarnaan help clap
        let a = ["--color=never".to_string(), "doctor".to_string()];
        assert_eq!(pref_of_args(a), Some(ColorPref::Never));
        let a = ["doctor".to_string(), "--color".to_string(), "always".to_string()];
        assert_eq!(pref_of_args(a), Some(ColorPref::Always));
        let a = ["doctor".to_string(), "--manifest".to_string(), "--color".to_string()];
        assert_eq!(pref_of_args(a), None, "--color tanpa nilai");
        let a = ["export".to_string(), "--".to_string(), "--color=always".to_string()];
        assert_eq!(pref_of_args(a), None, "setelah -- bukan lagi flag");
        let a: [String; 0] = [];
        assert_eq!(pref_of_args(a), None);
    }

    #[test]
    fn export_source_args_are_mutually_exclusive() {
        let r = Cli::try_parse_from(["stdir", "export", "--url", "u", "--trace", "t", "--out", "o"]);
        assert!(r.is_err(), "--url + --trace harus ditolak");
        let r = Cli::try_parse_from(["stdir", "export", "--out", "o"]);
        assert!(r.is_err(), "tanpa sumber harus ditolak");
        let r = Cli::try_parse_from(["stdir", "export", "--spec", "s.json", "--out", "o"]);
        assert!(r.is_ok());
    }

    #[test]
    fn profile_presets_match_ts_engine() {
        let strict = Profile::Strict.probe_args();
        assert!(strict.contains(&"--max-elements") && strict.windows(2).any(|w| w == ["--max-elements", "600"]));
        assert!(strict.contains(&"--time-window") && strict.windows(2).any(|w| w == ["--time-window", "6000"]));
        assert!(strict.contains(&"--interaction-discover"));
        let fast = Profile::Fast.probe_args();
        assert!(fast.windows(2).any(|w| w == ["--max-elements", "300"]));
        assert!(fast.windows(2).any(|w| w == ["--time-window", "2000"]));
    }

    // Kolom: label lebar 7, status lebar 10.
    fn row_line(label: &str, status: &str, detail: &str) -> String {
        format!("  {:<7}  {:<10}{}", label, status, detail)
    }

    /// `summary_text` mengembalikan teks (bukan `println!`): tanpa warna tidak ada
    /// escape dan status tetap sebagai teks.
    #[test]
    fn summary_plain_has_no_escapes_and_keeps_status_words() {
        let m = serde_json::json!({
            "mediaAudit": { "copied": 61, "referenced": 61, "missing": [] },
            "offlineVerification": { "ok": true, "deterministic": true },
            "visualVerification": { "ok": false, "verdict": "fail", "pass": 18, "fail": 4, "unverified": 2, "vacuous": 1 }
        });
        let p = Painter::off();
        let text = summary_text(
            &p,
            &m,
            Path::new("/o/out"),
            "export",
            &[PathBuf::from("/o/out/REPORT.md"), PathBuf::from("/o/out/REPORT.html")],
            false,
        );
        assert!(!text.contains('\x1b'), "tanpa warna: {text:?}");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            lines,
            vec![
                "● FAIL  export  /o/out",
                &row_line("visual", "fail", "pass 18 · fail 4 · unverified 2 · vacuous 1"),
                &row_line("offline", "ok", "deterministik ×2"),
                &row_line("media", "61/61", "disalin · tanpa missing"),
                &format!("  {:<7}  {}", "report", "/o/out/REPORT.md · REPORT.html"),
            ]
        );

        // visual di-skip + offline lolos → VISUAL UNVERIFIED (bukan PASS); skip bukan PASS
        let m2 = serde_json::json!({
            "mediaAudit": { "copied": 3, "referenced": 5, "missing": ["a.png"] },
            "offlineVerification": { "ok": true, "deterministic": true },
            "visualVerification": { "skipped": true, "reason": "tidak ada referensi" }
        });
        let text = summary_text(&p, &m2, Path::new("/t"), "verify", &[], true);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines, vec![
            "● VISUAL UNVERIFIED  verify  /t  (direktori sementara)",
            &row_line("visual", "skipped", "bukan PASS — tidak ada referensi"),
            &row_line("offline", "ok", "deterministik ×2"),
            &row_line("media", "3/5", "disalin · missing 1"),
        ]);

        // tanpa visual & offline → FAIL; keduanya dinyatakan tidak dijalankan
        let m3 = serde_json::json!({ "mediaAudit": { "copied": 3, "referenced": 5, "missing": [] } });
        let text = summary_text(&p, &m3, Path::new("/t"), "verify", &[], true);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines, vec![
            "● FAIL  verify  /t  (direktori sementara)",
            &row_line("visual", "—", "tidak dijalankan"),
            &row_line("offline", "—", "tidak dijalankan"),
            &row_line("media", "3/5", "disalin · tanpa missing"),
        ]);
    }

    /// Output berwarna: kolom tetap sejajar karena padding diberikan sebelum escape.
    #[test]
    fn summary_colored_keeps_columns_aligned() {
        let m = serde_json::json!({
            "mediaAudit": { "copied": 1, "referenced": 1, "missing": [] },
            "offlineVerification": { "ok": true, "deterministic": true },
            "visualVerification": { "ok": true, "verdict": "pass", "pass": 3, "fail": 0, "unverified": 0, "vacuous": 0 }
        });
        let text = summary_text(&Painter::new(theme::Depth::TrueColor), &m, Path::new("/o"), "export", &[], false);
        assert!(text.contains("\x1b[38;2;69;165;87m"), "hijau green-700 untuk lolos: {text:?}");
        // Setelah semua escape SGR dibuang, tata letak harus identik dengan mode polos.
        let strip = |l: &str| {
            let mut o = String::new();
            let mut chars = l.chars().peekable();
            while let Some(c) = chars.next() {
                if c == '\x1b' {
                    for x in chars.by_ref() {
                        if x == 'm' {
                            break;
                        }
                    }
                } else {
                    o.push(c);
                }
            }
            o
        };
        let plain = summary_text(&Painter::off(), &m, Path::new("/o"), "export", &[], false);
        assert_eq!(text.lines().map(strip).collect::<Vec<_>>(), plain.lines().collect::<Vec<_>>());
        let lines: Vec<&str> = plain.lines().collect();
        assert_eq!(lines[0], "● PASS  export  /o");
        assert_eq!(lines[1], row_line("visual", "pass", "pass 3 · fail 0 · unverified 0 · vacuous 0"));
        assert_eq!(lines[2], row_line("offline", "ok", "deterministik ×2"));
        assert_eq!(lines[3], row_line("media", "1/1", "disalin · tanpa missing"));
    }

    #[test]
    fn doctor_plain_output_is_readable() {
        let p = Painter::off();
        let checks = vec![
            Check { name: "engine_root", pass: true, detail: "/e".into(), required: true },
            Check { name: "node>=20", pass: true, detail: "v25.4.0".into(), required: true },
            Check { name: "build_cache", pass: false, detail: "not installed — first --build will run npm install (slower)".into(), required: false },
        ];
        let text = doctor_text(&p, "/e", &checks, true);
        assert!(!text.contains('\x1b'));
        // kolom nama selebar pemeriksaan dengan nama terpanjang
        let w = "build_cache".len();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines, vec![
            "stdir doctor",
            "engine root  /e",
            "",
            &format!("  ✓ {:<w$} {}", "engine_root", "/e"),
            &format!("  ✓ {:<w$} {}", "node>=20", "v25.4.0"),
            &format!("  ! {:<w$} {}", "build_cache", "not installed — first --build will run npm install (slower)"),
            "",
            "● ok  2/2 prasyarat lolos",
            "  lingkup : prasyarat lingkungan saja — capture, integritas halaman, dan fidelitas TIDAK diuji di sini (gunakan `stdir probe --url <url>`)",
        ]);

        // cache build tidak ikut menentukan verdict; prasyarat wajib gagal → not ok
        let text = doctor_text(&p, "", &[], false);
        assert!(text.contains("engine root  (tidak ditemukan)"));
        assert!(text.contains("● not ok  0/0 prasyarat lolos"));
        let failing = vec![Check { name: "npm", pass: false, detail: String::new(), required: true }];
        let text = doctor_text(&p, "/e", &failing, false);
        assert!(text.contains(&format!("  ✗ {:<3} ", "npm")), "{text}");
        assert!(text.contains("● not ok  0/1 prasyarat lolos"));
        assert!(text.ends_with('\n') && !text.ends_with("\n\n"), "diakhiri satu newline");
    }

    #[test]
    fn all_subcommand_flags_have_help_text() {
        let cmd = Cli::command();
        for sub in cmd.get_subcommands() {
            for arg in sub.get_arguments() {
                if arg.get_id() == "help" || arg.get_id() == "version" {
                    continue;
                }
                assert!(
                    arg.get_help().is_some(),
                    "flag `--{}` on subcommand `{}` must have help text",
                    arg.get_long().unwrap_or(arg.get_id().as_str()),
                    sub.get_name()
                );
            }
        }
    }
}
