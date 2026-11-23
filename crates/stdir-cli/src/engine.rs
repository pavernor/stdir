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

/// Urutan resolusi (kontrak STAGE102 §4.1):
/// (1) flag eksplisit, (2) env STDIR_HOME, (3) ancestor dari current_exe,
/// (4) current_dir. Error jelas bila tidak ditemukan.
pub fn resolve_engine_dir(
    explicit: Option<&Path>,
    env_home: Option<&str>,
    exe: &Path,
    cwd: &Path,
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
    Err(
        "engine root ST-DIR tidak ditemukan — pakai --engine-dir <path> atau set STDIR_HOME "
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
}
