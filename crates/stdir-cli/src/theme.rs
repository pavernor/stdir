//! Token warna & tipografi `stdir` — SATU sumber untuk output terminal (ANSI),
//! help clap, dan `REPORT.html` (CSS).
//!
//! Nilai diukur dari halaman live Vercel Geist pada 2026-12-08 (Pc-D, Chrome for
//! Testing 153.0.8010.12, 1440x900, skema terang & gelap). Bukti pengukuran:
//! `.design/mobbin-stdir/2026-12-08-stdir-vercel/` (`references.json`,
//! `proof/measure/*.tokens.json`). Jangan mengubah angka tanpa pengukuran baru.
//!
//! `stdir` BUKAN artek Vercel: hanya bahasa visualnya yang dipakai — tanpa logo,
//! wordmark, atau klaim kepemilikan apa pun.

use std::sync::OnceLock;

use clap::builder::Styles;
use clap::builder::styling::{Color, Effects, RgbColor, Style};

/// Preferensi `--color` (flag global).
#[derive(Clone, Copy, Debug, PartialEq, Eq, clap::ValueEnum)]
pub enum ColorPref {
    Auto,
    Always,
    Never,
}

/// Kedalaman warna yang dipahami terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Depth {
    Plain,
    Ansi16,
    Ansi256,
    TrueColor,
}

/// Nada semantik status: dipakai terminal, chip HTML, dan verdict.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Pass,
    Fail,
    Warn,
    Mute,
}

// ---------------------------------------------------------------- detection

/// Kedalaman warna dari `COLORTERM` dan `TERM` (murni, tanpa I/O — mudah diuji).
pub fn depth_of(colorterm: Option<&str>, term: Option<&str>) -> Depth {
    let ct = colorterm.unwrap_or("").to_ascii_lowercase();
    if ct.contains("truecolor") || ct.contains("24bit") {
        return Depth::TrueColor;
    }
    let t = term.unwrap_or("").to_ascii_lowercase();
    if t.contains("truecolor") || t.contains("direct") {
        Depth::TrueColor
    } else if t.contains("256color") {
        Depth::Ansi256
    } else {
        Depth::Ansi16
    }
}

/// Apakah warna boleh dipakai (murni). Urutannya mengikuti anstream yang juga
/// dipakai clap, supaya help dan output biasa selalu sepakat:
/// `--color` > `NO_COLOR` > `CLICOLOR_FORCE` > `CLICOLOR=0` > `TERM=dumb` > TTY.
pub fn colors_on(
    pref: ColorPref,
    no_color: Option<&str>,
    clicolor_force: Option<&str>,
    clicolor: Option<&str>,
    term: Option<&str>,
    is_tty: bool,
) -> bool {
    match pref {
        ColorPref::Always => return true,
        ColorPref::Never => return false,
        ColorPref::Auto => {}
    }
    // NO_COLOR non-kosong mematikan warna, apa pun yang lain.
    if no_color.map(|v| !v.is_empty()).unwrap_or(false) {
        return false;
    }
    // CLICOLOR_FORCE non-"0" memaksa warna, termasuk saat output bukan TTY.
    if clicolor_force.map(|v| v != "0").unwrap_or(false) {
        return true;
    }
    if clicolor == Some("0") || term == Some("dumb") {
        return false;
    }
    is_tty
}

/// Painter untuk file descriptor `fd` (1 = stdout, 2 = stderr).
pub fn painter(fd: i32, pref: ColorPref) -> Painter {
    if pref == ColorPref::Never {
        return Painter::off();
    }
    let is_tty = unsafe { libc::isatty(fd) == 1 };
    let env = |k: &str| std::env::var(k).ok();
    if colors_on(
        pref,
        env("NO_COLOR").as_deref(),
        env("CLICOLOR_FORCE").as_deref(),
        env("CLICOLOR").as_deref(),
        env("TERM").as_deref(),
        is_tty,
    ) {
        Painter::new(depth_of(env("COLORTERM").as_deref(), env("TERM").as_deref()))
    } else {
        Painter::off()
    }
}

// ---------------------------------------------------------------- painter

/// Warna peran terminal. Warna primer dibiarkan default terminal (terbaca di
/// latar terang maupun gelap); teks sekunder pakai `dim`, bukan abu-abu tetap.
pub struct Painter {
    depth: Depth,
}

const BLUE: (u8, u8, u8) = (0x00, 0x72, 0xf5); // --ds-blue-700 (sama di terang & gelap)
const GREEN: (u8, u8, u8) = (0x45, 0xa5, 0x57); // --ds-green-700
const RED: (u8, u8, u8) = (0xe5, 0x48, 0x4d); // --ds-red-700

impl Painter {
    pub const fn new(depth: Depth) -> Self {
        Painter { depth }
    }

    pub const fn off() -> Self {
        Painter { depth: Depth::Plain }
    }

    pub fn is_on(&self) -> bool {
        !matches!(self.depth, Depth::Plain)
    }

    fn wrap(&self, open: &str, close: &str, s: &str) -> String {
        if !self.is_on() || s.is_empty() {
            return s.to_string();
        }
        format!("{open}{s}{close}")
    }

    pub fn bold(&self, s: &str) -> String {
        self.wrap("\x1b[1m", "\x1b[22m", s)
    }

    pub fn dim(&self, s: &str) -> String {
        self.wrap("\x1b[2m", "\x1b[22m", s)
    }

    fn fg(&self, rgb: (u8, u8, u8), i256: u8, ansi16: u8, s: &str) -> String {
        let open = match self.depth {
            Depth::Plain => return s.to_string(),
            Depth::Ansi16 => format!("\x1b[{ansi16}m"),
            Depth::Ansi256 => format!("\x1b[38;5;{i256}m"),
            Depth::TrueColor => format!("\x1b[38;2;{};{};{}m", rgb.0, rgb.1, rgb.2),
        };
        self.wrap(&open, "\x1b[39m", s)
    }

    /// Aksen (tautan/label kunci): blue-700. Terdekat xterm-256: 26.
    pub fn accent(&self, s: &str) -> String {
        self.fg(BLUE, 26, 94, s)
    }

    /// Lolos: green-700. Terdekat xterm-256: 71.
    pub fn good(&self, s: &str) -> String {
        self.fg(GREEN, 71, 92, s)
    }

    /// Gagal: red-700. Terdekat xterm-256: 203.
    pub fn bad(&self, s: &str) -> String {
        self.fg(RED, 203, 91, s)
    }

    /// Peringatan: kuning bawaan terminal. Amber-700 Geist hanya mencapai 1,80:1
    /// di atas putih, jadi tidak dipakai sebagai warna teks terminal.
    pub fn warn(&self, s: &str) -> String {
        self.wrap("\x1b[33m", "\x1b[39m", s)
    }

    pub fn tone(&self, tone: Tone, s: &str) -> String {
        match tone {
            Tone::Pass => self.good(s),
            Tone::Fail => self.bad(s),
            Tone::Warn => self.warn(s),
            Tone::Mute => self.dim(s),
        }
    }

    /// Simbol status + teks, satu sumber untuk semua baris `stdir`.
    pub fn status(&self, tone: Tone, glyph: &str, s: &str) -> String {
        if s.is_empty() {
            self.tone(tone, glyph)
        } else {
            format!("{} {}", self.tone(tone, glyph), self.tone(tone, s))
        }
    }
}

// ---------------------------------------------------------------- clap help

const fn solid(r: u8, g: u8, b: u8) -> Style {
    Style::new().fg_color(Some(Color::Rgb(RgbColor(r, g, b))))
}

/// Gaya help/`--version`/error clap: monokrom + blue-700 untuk literal flag,
/// red-700 untuk error, green-700 untuk nilai valid (token terukur; anstream
/// menurunkannya ke kemampuan terminal saat warna `auto`).
pub const CLAP_STYLES: Styles = Styles::styled()
    .header(Style::new().bold())
    .usage(Style::new().bold())
    .literal(solid(0x00, 0x72, 0xf5))
    .error(solid(0xe5, 0x48, 0x4d).bold())
    .valid(solid(0x45, 0xa5, 0x57))
    .invalid(solid(0xe5, 0x48, 0x4d).bold().effects(Effects::STRIKETHROUGH))
    .context(Style::new().bold())
    .context_value(Style::new().bold());

// ---------------------------------------------------------------- token HTML

/// Satu token warna: nilai terang & gelap terukur + nama variabel asalnya.
pub struct ColorTok {
    pub name: &'static str,
    pub light: &'static str,
    pub dark: &'static str,
    pub source: &'static str,
}

/// Skala Geist terukur (lihat `references.json`, origin `measured-browser`).
/// Langkah skala: 700 = warna solid (titik/ikon), 900 = teks status,
/// 100 = latar baris status.
pub const COLORS: &[ColorTok] = &[
    ColorTok { name: "bg-page", light: "#fafafa", dark: "#000000", source: "--ds-background-200" },
    ColorTok { name: "bg", light: "#ffffff", dark: "#0a0a0a", source: "--ds-background-100" },
    ColorTok { name: "bg-subtle", light: "#f2f2f2", dark: "#1a1a1a", source: "--ds-gray-100" },
    ColorTok { name: "border", light: "#ebebeb", dark: "#2e2e2e", source: "--ds-gray-400" },
    ColorTok { name: "border-strong", light: "#c9c9c9", dark: "#454545", source: "--ds-gray-500" },
    ColorTok { name: "fg", light: "#171717", dark: "#ededed", source: "--ds-gray-1000" },
    ColorTok { name: "fg-muted", light: "#4d4d4d", dark: "#a1a1a1", source: "--ds-gray-900" },
    ColorTok { name: "fg-faint", light: "#8f8f8f", dark: "#8f8f8f", source: "--ds-gray-700" },
    ColorTok { name: "accent", light: "#0072f5", dark: "#52a8ff", source: "--geist-link-color" },
    ColorTok { name: "pass", light: "#45a557", dark: "#45a557", source: "--ds-green-700" },
    ColorTok { name: "pass-fg", light: "#297a3a", dark: "#62c073", source: "--ds-green-900" },
    ColorTok { name: "pass-bg", light: "#effbef", dark: "#0b2212", source: "--ds-green-100" },
    ColorTok { name: "warn", light: "#ffb224", dark: "#ffb224", source: "--ds-amber-700" },
    ColorTok { name: "warn-fg", light: "#a35200", dark: "#f2a20d", source: "--ds-amber-900" },
    ColorTok { name: "warn-bg", light: "#fff6e6", dark: "#291800", source: "--ds-amber-100" },
    ColorTok { name: "fail", light: "#e5484d", dark: "#e5484d", source: "--ds-red-700" },
    ColorTok { name: "fail-fg", light: "#cb2a2f", dark: "#ff6166", source: "--ds-red-900" },
    ColorTok { name: "fail-bg", light: "#fff0f0", dark: "#2a1314", source: "--ds-red-100" },
];

/// Deklarasi `--s-*` untuk satu skema. Nama variabel asal Geist dicatat sebagai
/// komentar CSS supaya laporan bisa diaudit tanpa membuka kode.
pub fn tokens_css(dark: bool) -> String {
    let mut s = String::with_capacity(COLORS.len() * 64);
    for t in COLORS {
        s.push_str(&format!(
            "--s-{}:{};/* {} */",
            t.name,
            if dark { t.dark } else { t.light },
            t.source
        ));
    }
    s
}

// ---------------------------------------------------------------- font

/// Geist Sans variabel (100–900), 69.576 byte, SHA-256
/// `5c5588027e59e74e205b9d6c7fd877b261091cee367f6bb3a8d505da14cae512`.
/// Berkas persis yang dilayani vercel.com (`Geist_Variable-s.p.2wz-lhd5-5z0-.woff2`),
/// tertangkap probe ST-DIR 2026-12-08.
const FONT_SANS: &[u8] = include_bytes!("../assets/fonts/Geist-Variable.woff2");
/// Geist Mono variabel (100–900), subset latin, 23.108 byte, SHA-256
/// `5f3d6ad60f29d6cb708414ec6887163d63bf197377ef5417d2483ff31ace6c3b`
/// (`07a39a8a4660cc7c.p.1v5bejj26fx9h.woff2`).
const FONT_MONO: &[u8] = include_bytes!("../assets/fonts/GeistMono-Variable-latin.woff2");
/// SIL Open Font License 1.1 — wajib ikut di setiap salinan font (OFL §2).
pub const FONT_LICENSE: &str = include_str!("../assets/fonts/OFL.txt");

/// Stack font terukur (`--font-sans`, `--font-mono` di vercel.com).
pub const FONT_SANS_STACK: &str = "\"Geist Sans\",\"GeistSans Fallback\",Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",Roboto,\"Helvetica Neue\",Arial,sans-serif";
pub const FONT_MONO_STACK: &str = "\"Geist Mono\",Menlo,Monaco,\"Lucida Console\",\"Liberation Mono\",\"DejaVu Sans Mono\",\"Bitstream Vera Sans Mono\",\"Courier New\",monospace";

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let b = [c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(T[(n >> 18 & 63) as usize] as char);
        out.push(T[(n >> 12 & 63) as usize] as char);
        out.push(if c.len() > 1 { T[(n >> 6 & 63) as usize] as char } else { '=' });
        out.push(if c.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// `<style>` lengkap untuk `REPORT.html`: font tertanam (base64), token terang
/// & gelap, lalu tata letak. Tanpa request jaringan, tanpa JavaScript.
pub fn report_css() -> String {
    static CSS: OnceLock<String> = OnceLock::new();
    CSS.get_or_init(build_report_css).clone()
}

fn build_report_css() -> String {
    // Stack font disisipkan ke konstanta tata letak sekali saja.
    let layout = LAYOUT
        .replace("FONT_SANS_STACK", FONT_SANS_STACK)
        .replace("FONT_MONO_STACK", FONT_MONO_STACK);
    let mut s = String::with_capacity(150_000);
    s.push_str("@font-face{font-family:\"Geist Sans\";font-style:normal;font-weight:100 900;font-display:block;src:url(data:font/woff2;base64,");
    s.push_str(&base64(FONT_SANS));
    s.push_str(")format(\"woff2\")}\n");
    s.push_str("@font-face{font-family:\"Geist Mono\";font-style:normal;font-weight:100 900;font-display:block;src:url(data:font/woff2;base64,");
    s.push_str(&base64(FONT_MONO));
    s.push_str(")format(\"woff2\")}\n");
    s.push_str(":root{color-scheme:light dark;");
    s.push_str(&tokens_css(false));
    s.push('}');
    s.push_str(&layout);
    s.push_str("@media(prefers-color-scheme:dark){:root{");
    s.push_str(&tokens_css(true));
    s.push_str("}}");
    s.push_str("@media print{:root{color-scheme:only light;");
    s.push_str(&tokens_css(false));
    s.push_str("}.band li,.chip,code,pre{-webkit-print-color-adjust:exact;print-color-adjust:exact}a{text-decoration:underline}}");
    s
}

/// Tata letak. Angka tipografi & jarak = peran Geist terukur (lihat
/// `decisions.md`): heading-40/32, 24/32, 16/24, lede 20/30, body 16/24,
/// label 14/20, 12/16; grid jarak 4·8·12·16·24·32·48·64; kolom baca 862px;
/// margin halaman 24px; radius 6px; tinggi header 64px.
const LAYOUT: &str = "\
*,*::before,*::after{box-sizing:border-box}\
html{-webkit-text-size-adjust:100%}\
body{margin:0;background:var(--s-bg-page);color:var(--s-fg);font-family:FONT_SANS_STACK;font-size:16px;line-height:24px;font-weight:400;-webkit-font-smoothing:antialiased}\
a{color:var(--s-accent);text-decoration:none}\
a:hover{text-decoration:underline}\
:focus-visible{outline:2px solid var(--s-accent);outline-offset:2px}\
code,pre{font-family:FONT_MONO_STACK}\
code{font-size:13.7143px;line-height:20px;color:var(--s-fg-muted);background:var(--s-bg-subtle);padding:2px 4px;border-radius:4px}\
pre{margin:0 0 16px;padding:12px 16px;background:var(--s-bg);border:1px solid var(--s-border);border-radius:6px;font-size:13px;line-height:20px;color:var(--s-fg);white-space:pre-wrap;overflow-wrap:anywhere}\
pre code{font-size:inherit;line-height:inherit;color:inherit;background:none;padding:0;border-radius:0}\
.mono{font-family:FONT_MONO_STACK;font-weight:400}\
.wrap{max-width:862px;margin:0 auto;padding:0 24px}\
.skip{position:absolute;left:-9999px;top:8px;padding:8px 12px;background:var(--s-bg);color:var(--s-fg);border:1px solid var(--s-border-strong);border-radius:6px}\
.skip:focus{left:8px;z-index:1}\
.masthead{min-height:64px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 24px;border-bottom:1px solid var(--s-border)}\
.identity{margin:0;font-size:14px;line-height:20px}\
.brand{font-family:FONT_MONO_STACK;font-weight:500}\
.brand-sub{margin-left:8px;color:var(--s-fg-muted)}\
.mast-meta{margin:0;display:flex;flex-wrap:wrap;gap:4px 24px;font-size:14px;line-height:20px;color:var(--s-fg-muted);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}\
main{padding:48px 0 64px}\
.title{margin:0;font-size:32px;line-height:40px;font-weight:600;letter-spacing:-.04em;overflow-wrap:anywhere}\
.lede{margin:12px 0 0;font-size:20px;line-height:30px;color:var(--s-fg-muted);overflow-wrap:anywhere}\
.verdict{margin-top:32px;padding:24px;border:1px solid var(--s-border-strong);border-radius:6px}\
.verdict-label{margin:0;font-size:14px;line-height:20px;color:var(--s-fg-muted)}\
.verdict-value{margin:8px 0 0;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.04em;color:var(--tone-fg)}\
.verdict-qual{margin:4px 0 0;font-size:14px;line-height:20px;color:var(--s-fg-muted)}\
.verdict-reason{margin:12px 0 0;max-width:68ch}\
.counts{display:grid;grid-template-columns:repeat(2,1fr);gap:16px 24px;margin:24px 0 0;padding-top:24px;border-top:1px solid var(--s-border)}\
.count dt{font-weight:400;font-size:14px;line-height:20px;color:var(--s-fg-muted)}\
.count dd{margin:0;font-size:24px;line-height:32px;font-weight:600;font-variant-numeric:tabular-nums}\
.facts{margin:32px 0 0;padding-top:24px;border-top:1px solid var(--s-border)}\
.facts>div+div{margin-top:12px}\
.facts dt{font-weight:400;font-size:14px;line-height:20px;color:var(--s-fg-muted)}\
.facts dd{margin:0;font-size:14px;line-height:20px;min-width:0;overflow-wrap:anywhere}\
.sec{margin-top:48px;padding-top:24px;border-top:1px solid var(--s-border)}\
h2{margin:0 0 12px;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.04em}\
h3{margin:24px 0 8px;font-size:16px;line-height:24px;font-weight:600;letter-spacing:-.02em}\
.sec>.facts:first-of-type,h2+.facts{margin-top:0;padding-top:0;border-top:0}\
.cap,p{margin:0 0 16px;max-width:68ch}\
.cap{color:var(--s-fg-muted);font-size:14px;line-height:20px}\
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}\
.chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:6px;background:var(--tone-bg);color:var(--tone-fg);font-size:12px;line-height:16px;font-weight:500;font-variant-numeric:tabular-nums}\
.chip::before{content:\"\";flex:none;width:6px;height:6px;border-radius:50%;background:var(--tone)}\
.chip-plain{background:var(--s-bg-subtle);color:var(--s-fg-muted)}\
.chip-plain::before{display:none}\
.table-wrap{overflow-x:auto;margin:0 0 16px}\
table{width:100%;border-collapse:collapse;font-size:14px;line-height:20px}\
caption{padding:0 0 8px;text-align:left;color:var(--s-fg-muted);font-size:14px;line-height:20px}\
th,td{padding:8px 16px 8px 0;text-align:left;vertical-align:baseline;border-bottom:1px solid var(--s-border)}\
th:last-child,td:last-child{padding-right:0}\
th{font-weight:500}\
td{color:var(--s-fg)}\
th.mono,td.mono{font-family:FONT_MONO_STACK;font-weight:400}\
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}\
.bad{color:var(--s-fail-fg);font-weight:500}\
.band{list-style:none;margin:0;padding:4px 0;border-radius:6px}\
.band li{padding:6px 12px;font-family:FONT_MONO_STACK;font-size:14px;line-height:20px;overflow-wrap:anywhere}\
.band li+li{margin-top:2px}\
.band-fail li{background:var(--s-fail-bg);color:var(--s-fail-fg)}\
.band-warn li{background:var(--s-warn-bg);color:var(--s-warn-fg)}\
.band-mute li{background:var(--s-bg-subtle);color:var(--s-fg)}\
.empty{color:var(--s-fg-muted)}\
footer{padding:24px 0 48px;border-top:1px solid var(--s-border);color:var(--s-fg-muted);font-size:14px;line-height:20px}\
footer p{margin:0}\
footer details{margin-top:8px;max-width:68ch}\
footer summary{cursor:pointer}\
footer pre{margin:8px 0 0;padding:0;border:0;background:none;color:var(--s-fg-muted);font-size:12px;line-height:16px}\
[data-tone=pass]{--tone:var(--s-pass);--tone-fg:var(--s-pass-fg);--tone-bg:var(--s-pass-bg)}\
[data-tone=fail]{--tone:var(--s-fail);--tone-fg:var(--s-fail-fg);--tone-bg:var(--s-fail-bg)}\
[data-tone=warn]{--tone:var(--s-warn);--tone-fg:var(--s-warn-fg);--tone-bg:var(--s-warn-bg)}\
[data-tone=mute]{--tone:var(--s-fg-faint);--tone-fg:var(--s-fg-muted);--tone-bg:var(--s-bg-subtle)}\
[data-tone=none]{--tone:transparent;--tone-fg:var(--s-fg);--tone-bg:transparent}\
.count[data-tone=none] dd{color:var(--s-fg)}\
@media(min-width:640px){\
.title{font-size:40px;line-height:48px;letter-spacing:-.06em}\
.mast-meta{justify-content:flex-end}\
.facts{display:grid;grid-template-columns:180px minmax(0,1fr);column-gap:24px;row-gap:12px}\
.facts>div{display:contents}\
.facts>div+div{margin-top:0}\
.counts{grid-template-columns:repeat(4,1fr)}\
.verdict{padding:32px}\
}\
";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn depth_follows_colorterm_and_term() {
        assert_eq!(depth_of(Some("truecolor"), Some("xterm-256color")), Depth::TrueColor);
        assert_eq!(depth_of(Some("24bit"), None), Depth::TrueColor);
        assert_eq!(depth_of(None, Some("xterm-256color")), Depth::Ansi256);
        assert_eq!(depth_of(None, Some("xterm")), Depth::Ansi16);
        assert_eq!(depth_of(None, None), Depth::Ansi16);
    }

    #[test]
    fn color_switch_precedence() {
        let tty = true;
        assert!(!colors_on(ColorPref::Auto, None, None, None, None, false), "bukan TTY: tanpa warna");
        assert!(colors_on(ColorPref::Auto, None, None, None, None, tty));
        assert!(colors_on(ColorPref::Auto, Some(""), None, None, None, tty), "NO_COLOR kosong tidak berlaku");
        assert!(!colors_on(ColorPref::Auto, Some("1"), None, None, None, tty), "NO_COLOR mematikan");
        assert!(!colors_on(ColorPref::Auto, Some("1"), Some("1"), None, None, false), "NO_COLOR menang atas CLICOLOR_FORCE");
        assert!(colors_on(ColorPref::Auto, None, Some("1"), None, None, false), "CLICOLOR_FORCE memaksa warna tanpa TTY");
        assert!(colors_on(ColorPref::Auto, None, Some("0"), None, None, tty), "CLICOLOR_FORCE=0 tidak memaksa apa pun; TTY tetap menentukan");
        assert!(!colors_on(ColorPref::Auto, None, Some("0"), None, None, false));
        assert!(!colors_on(ColorPref::Auto, None, None, Some("0"), None, tty));
        assert!(!colors_on(ColorPref::Auto, None, None, None, Some("dumb"), tty));
        assert!(colors_on(ColorPref::Always, None, Some("1"), None, Some("dumb"), false));
        assert!(!colors_on(ColorPref::Never, Some("1"), None, None, None, tty));
    }

    #[test]
    fn painter_plain_has_no_escapes_and_levels_downgrade() {
        let off = Painter::off();
        assert!(!off.is_on());
        assert_eq!(off.good("ok"), "ok");
        assert_eq!(off.bold("x"), "x");

        let t = Painter::new(Depth::TrueColor);
        assert_eq!(t.good("ok"), "\x1b[38;2;69;165;87mok\x1b[39m");
        assert_eq!(t.accent("a"), "\x1b[38;2;0;114;245ma\x1b[39m");
        assert_eq!(t.bad("e"), "\x1b[38;2;229;72;77me\x1b[39m");
        assert_eq!(t.warn("w"), "\x1b[33mw\x1b[39m");
        assert_eq!(t.dim("d"), "\x1b[2md\x1b[22m");

        let c256 = Painter::new(Depth::Ansi256);
        assert_eq!(c256.good("ok"), "\x1b[38;5;71mok\x1b[39m");

        let c16 = Painter::new(Depth::Ansi16);
        assert_eq!(c16.bad("e"), "\x1b[91me\x1b[39m");
        assert_eq!(c16.bad(""), "", "string kosong tidak diberi escape");
    }

    #[test]
    fn base64_roundtrip_prefix_and_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        // 3 byte pertama wOFF2 ("wOF2") ter-encode tanpa padding menjadi "d09G"
        assert!(base64(FONT_SANS).starts_with("d09G"), "magic wOF2 ter-encode");
        assert!(base64(FONT_MONO).starts_with("d09G"), "magic wOF2 ter-encode");
    }

    #[test]
    fn fonts_embedded_and_license_present() {
        let css = report_css();
        assert!(css.contains("font-family:\"Geist Sans\""));
        assert!(css.contains("font-family:\"Geist Mono\""));
        assert_eq!(css.matches("data:font/woff2;base64,").count(), 2);
        assert!(!css.contains("FONT_SANS_STACK") && !css.contains("FONT_MONO_STACK"));
        assert!(!css.contains("http://") && !css.contains("https://"), "tanpa request jaringan");
        assert!(FONT_LICENSE.contains("SIL OPEN FONT LICENSE Version 1.1"));
        assert!(FONT_LICENSE.contains("Copyright (c) 2023 Vercel"));
    }

    #[test]
    fn tokens_carry_both_schemes() {
        assert!(tokens_css(false).contains("--s-fg:#171717;"));
        assert!(tokens_css(true).contains("--s-fg:#ededed;"));
        for t in COLORS {
            assert!(t.light.starts_with('#') && t.light.len() == 7, "{}", t.name);
            assert!(t.dark.starts_with('#') && t.dark.len() == 7, "{}", t.name);
        }
    }
}
