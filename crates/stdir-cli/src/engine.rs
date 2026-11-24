//! Resolusi STDIR_HOME (engine root) — binary `stdir` harus bisa jalan dari CWD mana saja.
use std::path::{Path, PathBuf};

/// Direktori valid sebagai engine root ST-DIR.
pub fn is_engine_dir(dir: &Path) -> bool {
    dir.join("package.json").is_file()
        && dir.join("src/compiler/export-app.ts").is_file()
        && dir.join("src/probe/run.ts").is_file()
}

/// Jadikan path absolut relatif terhadap `cwd` (dipakai SEBELUM ganti current_dir ke engine root).
pub fn absolutize(p: &Path, cwd: &Path) -> PathBuf {
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        cwd.join(p)
    }
}

/// Path berkas konfigurasi default tempat installer menyimpan engine root:
/// `$XDG_CONFIG_HOME/stdir/engine-root` atau `$HOME/.config/stdir/engine-root`.
pub fn default_config_file() -> Option<PathBuf> {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg.is_empty() {
            return Some(PathBuf::from(xdg).join("stdir").join("engine-root"));
        }
    }
    std::env::var("HOME")
        .ok()
        .filter(|h| !h.is_empty())
        .map(|h| PathBuf::from(h).join(".config").join("stdir").join("engine-root"))
}

/// Urutan resolusi (kontrak STAGE102 §4.1 + dukungan installer config):
/// (1) flag eksplisit, (2) env STDIR_HOME, (3) ancestor dari current_exe,
/// (4) current_dir, (5) file konfigurasi installer (`engine-root`). Error jelas bila tidak ditemukan.
#[cfg(test)]
pub fn resolve_engine_dir(
    explicit: Option<&Path>,
    env_home: Option<&str>,
    exe: &Path,
    cwd: &Path,
) -> Result<PathBuf, String> {
    resolve_engine_dir_with_config(explicit, env_home, exe, cwd, None)
}

pub fn resolve_engine_dir_with_config(
    explicit: Option<&Path>,
    env_home: Option<&str>,
    exe: &Path,
    cwd: &Path,
    config_file: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(p) = explicit {
        let p = absolutize(p, cwd);
        return if is_engine_dir(&p) {
            Ok(p)
        } else {
            Err(format!(
                "--engine-dir {} bukan engine root ST-DIR (butuh package.json + src/compiler/export-app.ts + src/probe/run.ts)",
                p.display()
            ))
        };
    }
    if let Some(h) = env_home.filter(|s| !s.is_empty()) {
        let p = absolutize(Path::new(h), cwd);
        return if is_engine_dir(&p) {
            Ok(p)
        } else {
            Err(format!(
                "STDIR_HOME={} bukan engine root ST-DIR (butuh package.json + src/compiler/export-app.ts + src/probe/run.ts)",
                p.display()
            ))
        };
    }
    let mut cur = exe.parent();
    while let Some(dir) = cur {
        if is_engine_dir(dir) {
            return Ok(dir.to_path_buf());
        }
        cur = dir.parent();
    }
    if is_engine_dir(cwd) {
        return Ok(cwd.to_path_buf());
    }
    if let Some(cfg) = config_file {
        if let Ok(raw) = std::fs::read_to_string(cfg) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if is_engine_dir(&p) {
                    return Ok(p);
                }
            }
        }
    }
    Err(
        "engine root ST-DIR tidak ditemukan — jalankan ./scripts/install.sh, pakai --engine-dir <path>, atau set STDIR_HOME "
            .to_string()
            + "(direktori dengan package.json + src/compiler/export-app.ts + src/probe/run.ts)",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn make_engine(root: &Path) {
        fs::create_dir_all(root.join("src/compiler")).unwrap();
        fs::create_dir_all(root.join("src/probe")).unwrap();
        fs::write(root.join("package.json"), "{}").unwrap();
        fs::write(root.join("src/compiler/export-app.ts"), "// engine").unwrap();
        fs::write(root.join("src/probe/run.ts"), "// probe").unwrap();
    }

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stdir-cli-test-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn explicit_flag_wins_and_validates() {
        let eng = tmp("engine");
        make_engine(&eng);
        let cwd = tmp("cwd");
        let r = resolve_engine_dir(Some(&eng), None, Path::new("/nonexistent/bin/stdir"), &cwd);
        assert_eq!(r.unwrap(), eng);
    }

    #[test]
    fn explicit_flag_rejects_invalid_with_clear_error() {
        let bad = tmp("bad");
        let cwd = tmp("cwd2");
        let err = resolve_engine_dir(Some(&bad), None, Path::new("/x/stdir"), &cwd).unwrap_err();
        assert!(err.contains("--engine-dir"), "error harus jelas: {err}");
    }

    #[test]
    fn env_var_used_when_no_flag() {
        let eng = tmp("engine-env");
        make_engine(&eng);
        let cwd = tmp("cwd3");
        let r = resolve_engine_dir(None, Some(eng.to_str().unwrap()), Path::new("/x/stdir"), &cwd);
        assert_eq!(r.unwrap(), eng);
    }

    #[test]
    fn ancestor_of_exe_falls_back_then_cwd_then_error() {
        let eng = tmp("engine-anc");
        make_engine(&eng);
        let exe = eng.join("crates/stdir-cli/target/release/stdir");
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, "bin").unwrap();
        let cwd = tmp("cwd4");
        let r = resolve_engine_dir(None, None, &exe, &cwd);
        assert_eq!(r.unwrap(), eng, "harus ketemu lewat ancestor exe");

        let err = resolve_engine_dir(None, None, Path::new("/tmp/stdir"), &cwd).unwrap_err();
        assert!(err.contains("engine root"), "error jelas saat tidak ketemu: {err}");
    }

    #[test]
    fn absolutize_relative_to_cwd() {
        let cwd = Path::new("/tmp/work");
        assert_eq!(absolutize(Path::new("./my-app"), cwd), PathBuf::from("/tmp/work/my-app"));
        assert_eq!(absolutize(Path::new("/abs/x"), cwd), PathBuf::from("/abs/x"));
    }

    #[test]
    fn config_file_resolves_copied_binary_from_any_cwd() {
        let eng = tmp("engine-cfg");
        make_engine(&eng);
        let cwd = tmp("cwd-cfg");
        let cfg = cwd.join("engine-root");
        fs::write(&cfg, format!("{}\n", eng.display())).unwrap();
        let r = resolve_engine_dir_with_config(
            None,
            None,
            Path::new("/home/user/.local/bin/stdir"),
            &cwd,
            Some(&cfg),
        );
        assert_eq!(r.unwrap(), eng, "binary hasil copy harus menemukan engine via config file");

        // Invalid path in config file falls through to clear error
        fs::write(&cfg, "/path/tidak/ada\n").unwrap();
        let err = resolve_engine_dir_with_config(
            None,
            None,
            Path::new("/home/user/.local/bin/stdir"),
            &cwd,
            Some(&cfg),
        )
        .unwrap_err();
        assert!(err.contains("engine root"), "error jelas saat config invalid: {err}");
    }
}
