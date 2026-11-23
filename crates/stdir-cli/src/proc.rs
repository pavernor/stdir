//! Supervisi proses Unix anti-zombie: anak di-spawn di process group sendiri
//! (`process_group(0)`); SIGINT/SIGTERM (Ctrl-C) dan `--timeout` mematikan
//! SELURUH group (SIGTERM → grace 2s → SIGKILL) sehingga nol zombie
//! Chromium / `vite preview`.
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

// Field di bawah dipakai penuh oleh unit test (verifikasi no-orphan & capture);
// izinkan dead_code agar build release tetap 0 warnings.
#[allow(dead_code)]
pub struct Supervised {
    pub code: i32,
    pub pgid: i32,
    pub timed_out: bool,
    pub interrupted: bool,
    pub stdout: String,
    pub stderr: String,
    pub elapsed_ms: u128,
}

static CHILD_PGID: AtomicI32 = AtomicI32::new(0);
static INTERRUPTED: AtomicBool = AtomicBool::new(false);

fn kill_group(pgid: i32, sig: i32) {
    if pgid > 0 {
        unsafe { libc::kill(-pgid, sig) };
    }
}

/// Injeksi NODE_OPTIONS=--max-old-space-size=8192 bila belum diset.
pub fn ensure_node_options() -> String {
    let cur = std::env::var("NODE_OPTIONS").unwrap_or_default();
    if cur.contains("max-old-space-size") {
        cur
    } else {
        format!("{} --max-old-space-size=8192", cur).trim().to_string()
    }
}

/// Spawn `cmd args` di `cwd` dengan supervisi process group.
/// - `capture=false`: stdout/stderr anak di-stream langsung (real-time).
/// - `capture=true` (mode --json): output anak dikapture; stderr tetap
///   diteruskan ke stderr kita agar stdout kita tetap JSON murni.
pub fn run_supervised(
    cmd: &str,
    args: &[String],
    cwd: &Path,
    timeout_secs: Option<u64>,
    capture: bool,
) -> std::io::Result<Supervised> {
    let mut command = Command::new(cmd);
    command
        .args(args)
        .current_dir(cwd)
        .env("NODE_OPTIONS", ensure_node_options());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    if capture {
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
    } else {
        command.stdout(Stdio::inherit()).stderr(Stdio::inherit());
    }
    let mut child = command.spawn()?;
    let pgid = child.id() as i32;
    CHILD_PGID.store(pgid, Ordering::SeqCst);
    let _ = ctrlc::set_handler(move || {
        INTERRUPTED.store(true, Ordering::SeqCst);
        let pg = CHILD_PGID.load(Ordering::SeqCst);
        kill_group(pg, libc::SIGTERM);
    });

    let start = Instant::now();
    let timed_out = Arc::new(AtomicBool::new(false));
    if let Some(t) = timeout_secs {
        let to = timed_out.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(t));
            if unsafe { libc::kill(-pgid, 0) } == 0 {
                to.store(true, Ordering::SeqCst);
                kill_group(pgid, libc::SIGTERM);
                thread::sleep(Duration::from_secs(2)); // grace
                if unsafe { libc::kill(-pgid, 0) } == 0 {
                    kill_group(pgid, libc::SIGKILL);
                }
            }
        });
    }

    let (mut out, mut err) = (String::new(), String::new());
    let code = if capture {
        let mut child_out = child.stdout.take().expect("piped stdout");
        let mut child_err = child.stderr.take().expect("piped stderr");
        let out_thread = thread::spawn(move || {
            let mut s = String::new();
            let _ = child_out.read_to_string(&mut s);
            s
        });
        let err_thread = thread::spawn(move || {
            let mut s = String::new();
            let _ = child_err.read_to_string(&mut s);
            // log anak tetap mengalir ke stderr kita (stdout tetap murni JSON)
            let mut guard = std::io::stderr().lock();
            use std::io::Write;
            let _ = guard.write_all(s.as_bytes());
            s
        });
        let status = child.wait()?;
        out = out_thread.join().unwrap_or_default();
        err = err_thread.join().unwrap_or_default();
        status.code().unwrap_or(-1)
    } else {
        let status = child.wait()?;
        status.code().unwrap_or(-1)
    };

    Ok(Supervised {
        code,
        pgid,
        timed_out: timed_out.load(Ordering::SeqCst),
        interrupted: INTERRUPTED.load(Ordering::SeqCst),
        stdout: out,
        stderr: err,
        elapsed_ms: start.elapsed().as_millis(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_options_injected() {
        std::env::remove_var("NODE_OPTIONS");
        assert!(ensure_node_options().contains("--max-old-space-size=8192"));
    }

    /// Hitung anggota process group `pgid` yang masih HIDUP (state bukan Z).
    /// (Zombie yang di-reparent ke PID 1 bukan "yatim tersisa" — zombie tidak
    /// bisa jalan lagi; yang penting tidak ada proses hidup di group itu.)
    fn live_group_members(pgid: i32) -> usize {
        let mut count = 0;
        if let Ok(entries) = std::fs::read_dir("/proc") {
            for e in entries.flatten() {
                let name = e.file_name();
                let Ok(pid) = name.to_string_lossy().parse::<i32>() else { continue };
                let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { continue };
                let Some(close) = stat.rfind(')') else { continue };
                let fields: Vec<&str> = stat[close + 1..].split_whitespace().collect();
                // fields[0]=state, fields[1]=ppid, fields[2]=pgrp
                if fields.len() >= 3 && fields[2].parse::<i32>() == Ok(pgid) && fields[0] != "Z" {
                    count += 1;
                }
            }
        }
        count
    }

    #[test]
    fn timeout_kills_whole_process_group_no_orphans() {
        let cwd = std::env::temp_dir();
        let args = vec![
            "-c".to_string(),
            "sleep 30 & sleep 30; wait".to_string(),
        ];
        let s = run_supervised("sh", &args, &cwd, Some(1), true).expect("spawn sh");
        assert!(s.timed_out, "harus ter-timeout");
        assert!(
            s.elapsed_ms < 3000,
            "harus mati < 3s, aktual {}ms",
            s.elapsed_ms
        );
        // beri waktu singkat agar sinyal proses group tersampaikan penuh
        thread::sleep(Duration::from_millis(700));
        let live = live_group_members(s.pgid);
        assert_eq!(live, 0, "tidak boleh ada anggota group yang masih hidup: {live}");
    }

    #[test]
    fn capture_collects_output_and_exit_code() {
        let cwd = std::env::temp_dir();
        let args = vec!["-c".to_string(), "echo hello-out; echo hello-err 1>&2; exit 3".to_string()];
        let s = run_supervised("sh", &args, &cwd, None, true).expect("spawn sh");
        assert_eq!(s.code, 3);
        assert!(s.stdout.contains("hello-out"));
        assert!(s.stderr.contains("hello-err"));
    }
}
