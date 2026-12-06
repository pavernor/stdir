//! `stdir` — production CLI untuk mesin ST-DIR (TypeScript core tetap single
//! source of truth; binary ini hanya mensupervisi: resolve engine root,
//! spawn dengan process-group Unix + timeout anti-zombie, streaming output,
//! exit code terstandar, dan REPORT.md jujur dari export-manifest.json).
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{ArgGroup, Args, Parser, Subcommand};

mod engine;
mod proc;
mod report;

#[derive(Parser, Debug)]
#[command(
    name = "stdir",
    version,
    about = "ST-DIR production CLI — probe / export / verify / report mesin TypeScript (hybrid, anti-zombie)",
    long_about = None
)]
struct Cli {
    /// Path eksplisit ke engine root ST-DIR (prioritas tertinggi; bila tidak, pakai STDIR_HOME / ancestor exe / CWD)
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
    /// Verifikasi cepat kesiapan mesin (engine root, node>=20, npm/npx, Playwright/Chromium, cache build)
    Doctor {
        #[arg(long)]
        json: bool,
    },
    /// Probe situs live ke trace.json (preset profil strict/fast)
    Probe {
        #[arg(long)]
        url: String,
        #[arg(long)]
        out: PathBuf,
        #[arg(long, value_enum, default_value_t = Profile::Strict)]
        profile: Profile,
        #[arg(long)]
        channel: Option<String>,
        #[arg(long)]
        timeout: Option<u64>,
    },
    /// Export app standalone: --url | --trace | --spec (mutually exclusive) + REPORT.md otomatis
    #[command(group = ArgGroup::new("source").required(true).multiple(false).args(["url", "trace", "spec"]))]
    Export(ExportArgs),
    /// Verifikasi ulang pada trace yang sudah ada (temp dir bila --out tidak diisi)
    Verify {
        #[arg(long)]
        trace: PathBuf,
        #[arg(long)]
        out: Option<PathBuf>,
        #[arg(long)]
        offline_only: bool,
        #[arg(long)]
        visual_only: bool,
        #[arg(long)]
        channel: Option<String>,
        #[arg(long)]
        json: bool,
        #[arg(long)]
        timeout: Option<u64>,
    },
    /// Ubah export-manifest.json menjadi REPORT.md (pure Rust, <10ms)
    Report {
        #[arg(long)]
        manifest: PathBuf,
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

#[derive(Args, Debug)]
struct ExportArgs {
    #[arg(long)]
    url: Option<String>,
    #[arg(long)]
    trace: Option<PathBuf>,
    #[arg(long)]
    spec: Option<PathBuf>,
    #[arg(long)]
    out: PathBuf,
    #[arg(long, value_enum, default_value_t = Profile::Strict)]
    profile: Profile,
    #[arg(long)]
    auto_scene: bool,
    #[arg(long)]
    build: bool,
    #[arg(long)]
    verify_offline: bool,
    #[arg(long)]
    verify_visual: bool,
    #[arg(long)]
    portable: bool,
    #[arg(long)]
    channel: Option<String>,
    #[arg(long)]
    json: bool,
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

fn exit_from(code: i32, timed_out: bool, interrupted: bool) -> ExitCode {
    if timed_out || interrupted {
        eprintln!("[stdir] proses dihentikan (timeout={timed_out}, interrupt={interrupted}); process group dimatikan bersih");
    }
    ExitCode::from(if code < 0 { 1 } else { code as u8 })
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(code) => code,
        Err(msg) => {
            eprintln!("[stdir] error: {msg}");
            ExitCode::from(2)
        }
    }
}

fn run(cli: Cli) -> Result<ExitCode, String> {
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let root = engine_root_of(cli.engine_dir.as_deref())?;
    match cli.command {
        Command::Doctor { json } => cmd_doctor(&root, json),
        Command::Probe { url, out, profile, channel, timeout } => {
            // Absolutisasi SEBELUM ganti current_dir ke engine root.
            let out_abs = engine::absolutize(&out, &cwd);
            let mut args = vec!["tsx".to_string(), "src/probe/run.ts".to_string(),
                "--url".to_string(), url, "--out".to_string(), out_abs.display().to_string()];
            for a in profile.probe_args() {
                args.push(a.to_string());
            }
            args.push("--channel".to_string());
            args.push(channel.unwrap_or_else(|| "chrome".to_string()));
            let s = proc::run_supervised("npx", &args, &root, timeout, false)
                .map_err(|e| format!("spawn npx: {e}"))?;
            Ok(exit_from(s.code, s.timed_out, s.interrupted))
        }
        Command::Export(a) => cmd_export(&root, &cwd, a),
        Command::Verify { trace, out, offline_only, visual_only, channel, json, timeout } => {
            let trace_abs = engine::absolutize(&trace, &cwd);
            let (out_abs, made_temp) = match out {
                Some(o) => (engine::absolutize(&o, &cwd), false),
                None => {
                    let t = std::env::temp_dir().join(format!("stdir-verify-{}", std::process::id()));
                    (t, true)
                }
            };
            let mut args = vec!["tsx".to_string(), "src/compiler/export-app.ts".to_string(),
                "--trace".to_string(), trace_abs.display().to_string(),
                "--out".to_string(), out_abs.display().to_string(), "--build".to_string()];
            if visual_only {
                args.push("--verify-visual".to_string());
            } else if offline_only {
                args.push("--verify-offline".to_string());
            } else {
                args.push("--verify-offline".to_string());
                args.push("--verify-visual".to_string());
            }
            if let Some(ch) = channel {
                args.push("--channel".to_string());
                args.push(ch);
            }
            let s = proc::run_supervised("npx", &args, &root, timeout, json)
                .map_err(|e| format!("spawn npx: {e}"))?;
            let code = s.code;
            let manifest_path = out_abs.join("export-manifest.json");
            if code == 0 && manifest_path.is_file() {
                let manifest: serde_json::Value = serde_json::from_str(
                    &std::fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?,
                ).map_err(|e| format!("parse manifest: {e}"))?;
                if json {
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
                    print_summary(&manifest, &out_abs);
                }
            }
            if made_temp {
                let _ = std::fs::remove_dir_all(&out_abs);
            }
            Ok(exit_from(code, s.timed_out, s.interrupted))
        }
        Command::Report { manifest, out } => {
            let manifest_abs = engine::absolutize(&manifest, &cwd);
            let raw = std::fs::read_to_string(&manifest_abs)
                .map_err(|e| format!("baca manifest {}: {e}", manifest_abs.display()))?;
            let m: serde_json::Value = serde_json::from_str(&raw)
                .map_err(|e| format!("parse manifest {}: {e}", manifest_abs.display()))?;
            let md = report::render_report(&m);
            let out_path = out
                .map(|o| engine::absolutize(&o, &cwd))
                .unwrap_or_else(|| manifest_abs.parent().unwrap_or(Path::new(".")).join("REPORT.md"));
            std::fs::write(&out_path, &md).map_err(|e| format!("tulis {}: {e}", out_path.display()))?;
            println!("[stdir] REPORT.md → {}", out_path.display());
            Ok(ExitCode::SUCCESS)
        }
    }
}

fn cmd_doctor(root: &Path, json: bool) -> Result<ExitCode, String> {
    let mut checks: Vec<(&str, bool, String)> = Vec::new();

    let engine_ok = engine::is_engine_dir(root);
    let engine_path = root.display().to_string();
    checks.push(("engine_root", engine_ok, engine_path.clone()));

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
    checks.push(("node>=20", node_ok.0, format!("v{}", node_ok.1)));

    let has_npm = std::process::Command::new("npm").arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
    let has_npx = std::process::Command::new("npx").arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
    checks.push(("npm", has_npm, String::new()));
    checks.push(("npx", has_npx, String::new()));

    let playwright_ok = root.join("node_modules/playwright").is_dir();
    checks.push(("playwright_cache", playwright_ok, if playwright_ok { "node_modules/playwright ada".into() } else { "node_modules/playwright tidak ada".into() }));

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
    checks.push(("chromium_executable", chromium_ok, chromium_path));

    let demo_nm = root.join("playground-demo/node_modules").is_dir();
    checks.push(("build_cache_playground_demo", demo_nm, if demo_nm { "ada".into() } else { "tidak ada — build pertama lebih lama".into() }));

    let ok = checks.iter().all(|(name, pass, _)| *name == "build_cache_playground_demo" || *pass);
    if json {
        let obj = serde_json::json!({
            "ok": ok,
            // STAGE127: "ok" di sini = prasyarat lingkungan saja; bukan bukti capture berhasil.
            "scope": "environment-prerequisites-only",
            "captureTested": false,
            "engineRoot": engine_path,
            "checks": checks.iter().map(|(n, p, d)| serde_json::json!({"name": n, "ok": p, "detail": d})).collect::<Vec<_>>(),
        });
        println!("{}", serde_json::to_string_pretty(&obj).unwrap());
    } else {
        println!("[stdir] doctor — engine root: {}", if engine_path.is_empty() { "(tidak ditemukan)".into() } else { engine_path.clone() });
        for (n, p, d) in &checks {
            println!("  {} {} {}", if *p { "✓" } else { "✗" }, n, d);
        }
        println!("[stdir] overall: {}", if ok { "ok" } else { "NOT OK" });
        // STAGE127: insiden 2026-12-03 — "stdir doctor OK" dibaca sebagai bukti toolchain
        // sehat, padahal capture merekam halaman error. Doctor tidak pernah meluncurkan
        // browser; uji sesungguhnya adalah capture itu sendiri.
        println!("[stdir] lingkup : prasyarat lingkungan saja — capture, integritas halaman, dan fidelitas TIDAK diuji di sini (gunakan `stdir probe --url <url>`)");
    }
    Ok(ExitCode::from(if ok { 0 } else { 1 }))
}

fn cmd_export(root: &Path, cwd: &Path, a: ExportArgs) -> Result<ExitCode, String> {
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

    // REPORT.md otomatis dari manifest (jujur).
    let manifest_path = out_abs.join("export-manifest.json");
    if manifest_path.is_file() {
        let raw = std::fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
        if let Ok(m) = serde_json::from_str::<serde_json::Value>(&raw) {
            let md = report::render_report(&m);
            let report_path = out_abs.join("REPORT.md");
            let _ = std::fs::write(&report_path, &md);
            if a.json {
                let out = serde_json::json!({
                    "ok": code == 0,
                    "exitCode": code,
                    "timedOut": s.timed_out,
                    "out": out_abs.display().to_string(),
                    "report": report_path.display().to_string(),
                    "manifest": m,
                });
                println!("{}", serde_json::to_string_pretty(&out).unwrap());
            } else {
                print_summary(&m, &out_abs);
                println!("[stdir] REPORT.md → {}", report_path.display());
            }
        }
    } else if a.json {
        println!("{}", serde_json::to_string_pretty(&serde_json::json!({
            "ok": false, "exitCode": code, "timedOut": s.timed_out, "out": out_abs.display().to_string(),
            "error": "export-manifest.json tidak ditemukan"
        })).unwrap());
    }
    Ok(exit_from(code, s.timed_out, s.interrupted))
}

fn print_summary(m: &serde_json::Value, out: &Path) {
    let get = |k: &str| m.get(k).cloned().unwrap_or(serde_json::Value::Null);
    println!("[stdir] out: {}", out.display());
    let ma = get("mediaAudit");
    println!(
        "[stdir] media: {}/{} copied (missing={})",
        ma.get("copied").and_then(|v| v.as_u64()).unwrap_or(0),
        ma.get("referenced").and_then(|v| v.as_u64()).unwrap_or(0),
        ma.get("missing").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0)
    );
    if let Some(ov) = m.get("offlineVerification").filter(|v| !v.is_null()) {
        println!(
            "[stdir] offline: ok={} det={}",
            ov.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
            ov.get("deterministic").and_then(|v| v.as_bool()).unwrap_or(false)
        );
    }
    if let Some(vv) = m.get("visualVerification").filter(|v| !v.is_null()) {
        println!(
            "[stdir] visual: verdict={} ok={} (pass={}, fail={}, unverified={}, vacuous={})",
            vv.get("verdict").and_then(|v| v.as_str()).unwrap_or("-"),
            vv.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
            vv.get("pass").and_then(|v| v.as_u64()).unwrap_or(0),
            vv.get("fail").and_then(|v| v.as_u64()).unwrap_or(0),
            vv.get("unverified").and_then(|v| v.as_u64()).unwrap_or(0),
            vv.get("vacuous").and_then(|v| v.as_u64()).unwrap_or(0)
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_parses_all_five_subcommands() {
        let c = Cli::try_parse_from(["stdir", "doctor", "--json"]).unwrap();
        assert!(matches!(c.command, Command::Doctor { json: true }));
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
        assert!(matches!(c.command, Command::Report { .. }));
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
}
