//! Runtime discovery and verified on-demand installation for FFmpeg and ffprobe.
//!
//! Resolution priority (never requires users to modify Windows `PATH`):
//! 1. Explicit environment overrides (`VJEXA_FFMPEG_PATH` / `VJEXA_FFPROBE_PATH`)
//! 2. Bundled Tauri resource directories next to the VJexa executable
//! 3. App-managed runtime directory (`app_local_data_dir()/runtime/ffmpeg/`)
//! 4. System `PATH`
//! 5. Missing

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use zip::ZipArchive;

pub const FFMPEG_ENV_OVERRIDE: &str = "VJEXA_FFMPEG_PATH";
pub const FFPROBE_ENV_OVERRIDE: &str = "VJEXA_FFPROBE_PATH";

/// Official LGPL build release feed (overridable at CI compile time with pinned values).
pub const DEFAULT_FFMPEG_RELEASE_TAG_BASE: &str =
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest";
pub const DEFAULT_FFMPEG_CHECKSUMS_URL: &str =
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256";
pub const DEFAULT_FFMPEG_LICENSE_NOTE: &str =
    "FFmpeg LGPL v2.1+ Windows x64 static build (BtbN/FFmpeg-Builds, https://github.com/BtbN/FFmpeg-Builds)";

/// Allowlisted HTTPS hosts for FFmpeg runtime download and checksum verification.
pub const ALLOWED_FFMPEG_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

/// Maximum single extracted binary size (300 MiB) to guard against zip bombs.
pub const MAX_EXTRACTED_BINARY_BYTES: u64 = 300 * 1024 * 1024;
/// Maximum archive download size (350 MiB).
pub const MAX_DOWNLOAD_ARCHIVE_BYTES: u64 = 350 * 1024 * 1024;
/// Maximum checksum manifest size (1 MiB).
pub const MAX_CHECKSUMS_BYTES: usize = 1024 * 1024;

static RUNTIME_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Origin where a resolved FFmpeg/ffprobe binary was discovered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BinarySource {
    EnvOverride,
    BundledResource,
    AppManaged,
    SystemPath,
    Missing,
}

impl BinarySource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::EnvOverride => "env-override",
            Self::BundledResource => "bundled-resource",
            Self::AppManaged => "app-managed",
            Self::SystemPath => "system-path",
            Self::Missing => "missing",
        }
    }
}

/// Resolution result for a single runtime tool binary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedBinary {
    pub path: Option<String>,
    pub source: BinarySource,
}

impl ResolvedBinary {
    pub fn program_or_default<'a>(&'a self, fallback: &'a str) -> &'a str {
        self.path.as_deref().unwrap_or(fallback)
    }

    pub fn is_available(&self) -> bool {
        self.source != BinarySource::Missing
    }
}

/// Combined discovery snapshot for `ffmpeg` and `ffprobe`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeToolPaths {
    pub ffmpeg: ResolvedBinary,
    pub ffprobe: ResolvedBinary,
    pub app_managed_dir: Option<String>,
}

/// Result returned after extracting verified FFmpeg binaries from a ZIP archive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtractedRuntimeFiles {
    pub ffmpeg_path: String,
    pub ffprobe_path: String,
    pub license_path: Option<String>,
}

pub fn executable_filename(base: &str) -> String {
    if cfg!(windows) {
        format!("{}.exe", base)
    } else {
        base.to_string()
    }
}

fn candidate_bundled_paths(exe_dir: &Path, filename: &str) -> Vec<PathBuf> {
    vec![
        exe_dir.join(filename),
        exe_dir.join("ffmpeg").join(filename),
        exe_dir.join("resources").join("ffmpeg").join(filename),
        exe_dir.join("binaries").join(filename),
    ]
}

fn find_in_path_var(path_var: &str, filename: &str) -> Option<PathBuf> {
    for dir in std::env::split_paths(path_var) {
        let candidate = dir.join(filename);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Pure resolver helper usable in unit tests without mutating global env vars.
pub fn resolve_binary_with(
    base: &str,
    env_override: Option<&str>,
    exe_dir: Option<&Path>,
    app_managed_dir: Option<&Path>,
    path_var: Option<&str>,
) -> ResolvedBinary {
    if let Some(raw) = env_override {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = Path::new(trimmed);
            if p.is_file() {
                return ResolvedBinary {
                    path: Some(p.to_string_lossy().to_string()),
                    source: BinarySource::EnvOverride,
                };
            }
        }
    }

    let filename = executable_filename(base);
    if let Some(dir) = exe_dir {
        for candidate in candidate_bundled_paths(dir, &filename) {
            if candidate.is_file() {
                return ResolvedBinary {
                    path: Some(candidate.to_string_lossy().to_string()),
                    source: BinarySource::BundledResource,
                };
            }
        }
    }

    if let Some(managed_dir) = app_managed_dir {
        let candidate = managed_dir.join(&filename);
        if candidate.is_file() {
            return ResolvedBinary {
                path: Some(candidate.to_string_lossy().to_string()),
                source: BinarySource::AppManaged,
            };
        }
    }

    if let Some(raw_path) = path_var {
        if let Some(found) = find_in_path_var(raw_path, &filename) {
            return ResolvedBinary {
                path: Some(found.to_string_lossy().to_string()),
                source: BinarySource::SystemPath,
            };
        }
    }

    ResolvedBinary {
        path: None,
        source: BinarySource::Missing,
    }
}

/// Resolves `ffmpeg` and `ffprobe` for the current host process with optional app-managed dir.
pub fn discover_runtime_tools_with_dir(app_managed_dir: Option<&Path>) -> RuntimeToolPaths {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    let path_var = std::env::var("PATH").ok();
    let ffmpeg_env = std::env::var(FFMPEG_ENV_OVERRIDE).ok();
    let ffprobe_env = std::env::var(FFPROBE_ENV_OVERRIDE).ok();

    RuntimeToolPaths {
        ffmpeg: resolve_binary_with(
            "ffmpeg",
            ffmpeg_env.as_deref(),
            exe_dir.as_deref(),
            app_managed_dir,
            path_var.as_deref(),
        ),
        ffprobe: resolve_binary_with(
            "ffprobe",
            ffprobe_env.as_deref(),
            exe_dir.as_deref(),
            app_managed_dir,
            path_var.as_deref(),
        ),
        app_managed_dir: app_managed_dir.map(|p| p.to_string_lossy().to_string()),
    }
}

/// Resolves `ffmpeg` and `ffprobe` without an app-managed directory.
pub fn discover_runtime_tools() -> RuntimeToolPaths {
    discover_runtime_tools_with_dir(None)
}

/// Validates that a download URL uses HTTPS and targets an explicitly allowlisted host.
pub fn is_allowed_ffmpeg_download_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(&['/', '?', '#'][..]).next().unwrap_or("");
    if authority.is_empty()
        || authority.contains('@')
        || authority.contains('\\')
        || authority.contains(' ')
    {
        return false;
    }
    let host = match authority.split_once(':') {
        Some((h, port)) => {
            if port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
                return false;
            }
            h
        }
        None => authority,
    };
    ALLOWED_FFMPEG_DOWNLOAD_HOSTS.contains(&host.to_ascii_lowercase().as_str())
}

/// Returns `true` when `raw` is an exact 64-character hexadecimal SHA-256 digest.
pub fn is_valid_sha256_hex(raw: &str) -> bool {
    let t = raw.trim();
    t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Computes lowercase hex SHA-256 digest for bytes.
pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{:02x}", b);
    }
    out
}

/// Verifies a SHA-256 digest read from a file in streaming fashion (constant memory).
pub fn compute_file_sha256_hex(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("Failed to open archive: {}", e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => hasher.update(&buf[..n]),
            Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("Failed while hashing archive: {}", e)),
        }
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{:02x}", b);
    }
    Ok(out)
}

/// Verifies an actual SHA-256 hex digest against an expected pinned 64-char hex digest.
pub fn verify_sha256_hex(actual_bytes: &[u8], expected_hex: &str) -> Result<(), String> {
    let expected = expected_hex.trim().to_ascii_lowercase();
    if !is_valid_sha256_hex(&expected) {
        return Err("Expected SHA-256 checksum is invalid or malformed.".to_string());
    }
    let actual = compute_sha256_hex(actual_bytes);
    if !constant_time_eq_bytes(actual.as_bytes(), expected.as_bytes()) {
        return Err(format!(
            "SHA-256 checksum mismatch (expected {}, got {}).",
            expected, actual
        ));
    }
    Ok(())
}

/// Verifies a precomputed hex digest against an expected hex digest in constant time.
pub fn verify_sha256_digest(actual_hex: &str, expected_hex: &str) -> Result<(), String> {
    let actual = actual_hex.trim().to_ascii_lowercase();
    let expected = expected_hex.trim().to_ascii_lowercase();
    if !is_valid_sha256_hex(&expected) || !is_valid_sha256_hex(&actual) {
        return Err("SHA-256 checksum is invalid or malformed.".to_string());
    }
    if !constant_time_eq_bytes(actual.as_bytes(), expected.as_bytes()) {
        return Err(format!(
            "SHA-256 checksum mismatch (expected {}, got {}).",
            expected, actual
        ));
    }
    Ok(())
}

fn constant_time_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Selects the preferred static Windows x64 LGPL archive filename and SHA-256 from
/// a BtbN `checksums.sha256` manifest. Never picks GPL or shared DLL builds.
pub fn select_lgpl_win64_from_checksums(checksums_text: &str) -> Option<(String, String)> {
    let mut candidates: Vec<(u8, String, String)> = Vec::new();
    for line in checksums_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        let clean_name = raw_name.trim_start_matches('*');
        if !is_valid_sha256_hex(hash) {
            continue;
        }
        let lower = clean_name.to_ascii_lowercase();
        if !lower.ends_with(".zip")
            || !lower.contains("win64-lgpl")
            || lower.contains("shared")
            || lower.contains("gpl")
                && !lower.contains("lgpl")
            || lower.contains('/')
            || lower.contains('\\')
            || lower.contains("..")
        {
            continue;
        }
        // Prefer stable release branch builds (n7.1 -> n8.x -> other nX -> master)
        let priority = if lower.contains("ffmpeg-n7.1-") {
            0
        } else if lower.contains("ffmpeg-n8.") {
            1
        } else if lower.contains("ffmpeg-n") {
            2
        } else {
            3
        };
        candidates.push((priority, clean_name.to_string(), hash.to_ascii_lowercase()));
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    candidates.into_iter().next().map(|(_, name, hash)| (name, hash))
}

/// Finds the exact SHA-256 digest for a specific archive filename in a `checksums.sha256` file.
pub fn parse_checksum_for_asset(checksums_text: &str, asset_name: &str) -> Option<String> {
    let target = asset_name.trim().to_ascii_lowercase();
    for line in checksums_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        let clean_name = raw_name.trim_start_matches('*').to_ascii_lowercase();
        if clean_name == target && is_valid_sha256_hex(hash) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

/// Returns compile-time pinned `(zip_url, sha256)` when set by Windows CI, if valid.
pub fn compile_time_pinned_ffmpeg() -> Option<(String, String)> {
    let url = option_env!("VJEXA_FFMPEG_ZIP_URL")?.trim();
    let sha = option_env!("VJEXA_FFMPEG_SHA256")?.trim();
    if is_allowed_ffmpeg_download_url(url) && is_valid_sha256_hex(sha) {
        Some((url.to_string(), sha.to_ascii_lowercase()))
    } else {
        None
    }
}

/// Rejects absolute paths, drive-letter prefixes, parent directory traversal (`..`),
/// backslashes used to escape, and NUL bytes inside ZIP entry names.
pub fn is_safe_archive_entry_path(entry_name: &str) -> bool {
    if entry_name.is_empty() || entry_name.contains('\0') {
        return false;
    }
    if entry_name.starts_with('/') || entry_name.starts_with('\\') {
        return false;
    }
    let normalized = entry_name.replace('\\', "/");
    if normalized.starts_with('/') {
        return false;
    }
    // Reject Windows drive-letter paths (e.g. "C:/foo" or "C:foo")
    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return false;
    }
    for segment in normalized.split('/') {
        if segment == ".." {
            return false;
        }
    }
    let path = Path::new(&normalized);
    for comp in path.components() {
        match comp {
            Component::Prefix(_) | Component::RootDir | Component::ParentDir => return false,
            Component::CurDir | Component::Normal(_) => {}
        }
    }
    true
}

/// Maps a safe archive entry path to one of the allowlisted output filenames we extract.
/// Strictly matches `ffmpeg.exe`, `ffprobe.exe`, or `LICENSE.txt` at root or `bin/` depth.
pub fn classify_ffmpeg_archive_entry(entry_name: &str) -> Option<&'static str> {
    if !is_safe_archive_entry_path(entry_name) {
        return None;
    }
    let normalized = entry_name.replace('\\', "/");
    let parts: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return None;
    }
    let file_lower = parts.last()?.to_ascii_lowercase();
    match file_lower.as_str() {
        "ffmpeg.exe" => {
            if parts.len() == 1
                || parts.len() == 2 && parts[0].eq_ignore_ascii_case("bin")
                || parts.len() == 3 && parts[1].eq_ignore_ascii_case("bin")
            {
                Some("ffmpeg.exe")
            } else {
                None
            }
        }
        "ffprobe.exe" => {
            if parts.len() == 1
                || parts.len() == 2 && parts[0].eq_ignore_ascii_case("bin")
                || parts.len() == 3 && parts[1].eq_ignore_ascii_case("bin")
            {
                Some("ffprobe.exe")
            } else {
                None
            }
        }
        "license.txt" => {
            if parts.len() <= 2 {
                Some("LICENSE.txt")
            } else {
                None
            }
        }
        _ => None,
    }
}

fn atomic_write_stream(target: &Path, reader: &mut impl Read, max_bytes: u64) -> Result<u64, String> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create runtime directory: {}", e))?;
        }
    }
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("binary");
    let seq = RUNTIME_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = target.with_file_name(format!(".{}.{}.{}.tmp", file_name, std::process::id(), seq));

    let write_res = (|| -> Result<u64, String> {
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("Could not create temp file: {}", e))?;
        let mut limited = reader.take(max_bytes.saturating_add(1));
        let mut total = 0u64;
        let mut buf = [0u8; 64 * 1024];
        loop {
            match limited.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    total = total.saturating_add(n as u64);
                    if total > max_bytes {
                        return Err(format!(
                            "Archive entry '{}' exceeded safety size limit.",
                            file_name
                        ));
                    }
                    out.write_all(&buf[..n])
                        .map_err(|e| format!("Write failed: {}", e))?;
                }
                Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(format!("Read failed: {}", e)),
            }
        }
        out.sync_all().map_err(|e| format!("Sync failed: {}", e))?;
        Ok(total)
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }

    if let Err(rename_err) = fs::rename(&tmp, target) {
        #[cfg(windows)]
        {
            if target.exists() {
                let backup =
                    target.with_file_name(format!(".{}.{}.{}.bak", file_name, std::process::id(), seq));
                if let Err(bak_err) = fs::rename(target, &backup) {
                    let _ = fs::remove_file(&tmp);
                    return Err(format!("Failed to replace existing {}: {}", file_name, bak_err));
                }
                if let Err(swap_err) = fs::rename(&tmp, target) {
                    let _ = fs::remove_file(&tmp);
                    let _ = fs::rename(&backup, target);
                    return Err(format!("Failed to finalize {}: {}", file_name, swap_err));
                }
                let _ = fs::remove_file(&backup);
            } else {
                let _ = fs::remove_file(&tmp);
                return Err(format!("Failed to finalize {}: {}", file_name, rename_err));
            }
        }
        #[cfg(not(windows))]
        {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Failed to finalize {}: {}", file_name, rename_err));
        }
    }

    write_res
}

/// Safely extracts strictly `ffmpeg.exe`, `ffprobe.exe`, and optional `LICENSE.txt`
/// from a verified ZIP archive into `dest_dir`. Blocks symlinks, zip-slip paths,
/// unexpected files, and oversized entries.
pub fn extract_ffmpeg_binaries_from_zip(
    zip_path: &Path,
    dest_dir: &Path,
) -> Result<ExtractedRuntimeFiles, String> {
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Could not create FFmpeg runtime directory: {}", e))?;
    let file = fs::File::open(zip_path).map_err(|e| format!("Could not open ZIP archive: {}", e))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("Invalid FFmpeg ZIP archive: {}", e))?;

    // Pre-pass: validate every entry (zip-slip, symlinks, size cap) and confirm both
    // required binaries exist BEFORE writing a single byte into `dest_dir`.
    let mut planned: Vec<(usize, &'static str)> = Vec::new();
    let mut planned_names = HashSet::new();
    for idx in 0..archive.len() {
        let entry = archive
            .by_index(idx)
            .map_err(|e| format!("Could not read ZIP entry {}: {}", idx, e))?;
        let raw_name = entry.name().to_string();

        if !is_safe_archive_entry_path(&raw_name) {
            return Err(format!("Unsafe archive entry path rejected: {}", raw_name));
        }
        // Reject symbolic links (POSIX mode bit S_IFLNK)
        if entry
            .unix_mode()
            .map(|m| (m & 0o170000) == 0o120000)
            .unwrap_or(false)
        {
            return Err(format!("Symbolic link entry rejected: {}", raw_name));
        }
        if entry.is_dir() {
            continue;
        }
        let Some(target_name) = classify_ffmpeg_archive_entry(&raw_name) else {
            continue;
        };
        if entry.size() > MAX_EXTRACTED_BINARY_BYTES {
            return Err(format!(
                "Archive entry '{}' exceeds maximum allowed size.",
                raw_name
            ));
        }
        if planned_names.insert(target_name) {
            planned.push((idx, target_name));
        }
    }

    if !planned_names.contains("ffmpeg.exe") {
        return Err("Verified archive did not contain ffmpeg.exe.".to_string());
    }
    if !planned_names.contains("ffprobe.exe") {
        return Err("Verified archive did not contain ffprobe.exe.".to_string());
    }

    let mut ffmpeg_path: Option<PathBuf> = None;
    let mut ffprobe_path: Option<PathBuf> = None;
    let mut license_path: Option<PathBuf> = None;

    for (idx, target_name) in planned {
        let mut entry = archive
            .by_index(idx)
            .map_err(|e| format!("Could not read ZIP entry {}: {}", idx, e))?;
        let target_path = dest_dir.join(target_name);
        atomic_write_stream(&target_path, &mut entry, MAX_EXTRACTED_BINARY_BYTES)?;

        match target_name {
            "ffmpeg.exe" => ffmpeg_path = Some(target_path),
            "ffprobe.exe" => ffprobe_path = Some(target_path),
            "LICENSE.txt" => license_path = Some(target_path),
            _ => {}
        }
    }

    let Some(ffmpeg) = ffmpeg_path else {
        return Err("Verified archive did not contain ffmpeg.exe.".to_string());
    };
    let Some(ffprobe) = ffprobe_path else {
        return Err("Verified archive did not contain ffprobe.exe.".to_string());
    };

    Ok(ExtractedRuntimeFiles {
        ffmpeg_path: ffmpeg.to_string_lossy().to_string(),
        ffprobe_path: ffprobe.to_string_lossy().to_string(),
        license_path: license_path.map(|p| p.to_string_lossy().to_string()),
    })
}

/// Builds a safe HTTPS-only `reqwest::Client` whose redirect policy rejects any
/// non-HTTPS or non-allowlisted host redirect target.
pub fn build_safe_download_client() -> Result<reqwest::Client, String> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 6 {
            return attempt.error("Too many HTTP redirects while downloading FFmpeg.");
        }
        if !is_allowed_ffmpeg_download_url(attempt.url().as_str()) {
            let msg = format!("Blocked redirect to untrusted host: {}", attempt.url().as_str());
            return attempt.error(msg);
        }
        attempt.follow()
    });

    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(300))
        .redirect(policy)
        .user_agent(format!("VJexa/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Failed to initialize HTTPS client: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "vjexa_runtime_test_{}_{}_{}",
            label,
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn build_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            let options = SimpleFileOptions::default();
            for (name, data) in entries {
                writer.start_file(*name, options).expect("start_file");
                writer.write_all(data).expect("write_all");
            }
            writer.finish().expect("finish zip");
        }
        cursor.into_inner()
    }

    #[test]
    fn prefers_env_then_bundled_then_app_managed_then_system_path_then_missing() {
        let root = temp_dir("priority5");
        let name = executable_filename("ffmpeg");
        let env_bin = root.join("custom").join(&name);
        let bundled_dir = root.join("exe");
        let bundled_bin = bundled_dir.join("resources").join("ffmpeg").join(&name);
        let managed_dir = root.join("appdata").join("runtime").join("ffmpeg");
        let managed_bin = managed_dir.join(&name);
        let path_dir = root.join("sysbin");
        let path_bin = path_dir.join(&name);
        let empty_dir = root.join("empty");

        fs::create_dir_all(env_bin.parent().unwrap()).unwrap();
        fs::create_dir_all(bundled_bin.parent().unwrap()).unwrap();
        fs::create_dir_all(&managed_dir).unwrap();
        fs::create_dir_all(&path_dir).unwrap();
        fs::create_dir_all(&empty_dir).unwrap();
        fs::write(&env_bin, b"env").unwrap();
        fs::write(&bundled_bin, b"bundled").unwrap();
        fs::write(&managed_bin, b"managed").unwrap();
        fs::write(&path_bin, b"path").unwrap();

        let env_str = env_bin.to_string_lossy().to_string();
        let path_str = path_dir.to_string_lossy().to_string();

        assert_eq!(
            resolve_binary_with(
                "ffmpeg",
                Some(&env_str),
                Some(&bundled_dir),
                Some(&managed_dir),
                Some(&path_str),
            )
            .source,
            BinarySource::EnvOverride
        );
        assert_eq!(
            resolve_binary_with(
                "ffmpeg",
                None,
                Some(&bundled_dir),
                Some(&managed_dir),
                Some(&path_str),
            )
            .source,
            BinarySource::BundledResource
        );
        assert_eq!(
            resolve_binary_with(
                "ffmpeg",
                None,
                Some(&empty_dir),
                Some(&managed_dir),
                Some(&path_str),
            )
            .source,
            BinarySource::AppManaged
        );
        assert_eq!(
            resolve_binary_with(
                "ffmpeg",
                None,
                Some(&empty_dir),
                Some(&empty_dir),
                Some(&path_str),
            )
            .source,
            BinarySource::SystemPath
        );
        let missing = resolve_binary_with(
            "ffmpeg",
            None,
            Some(&empty_dir),
            Some(&empty_dir),
            None,
        );
        assert_eq!(missing.source, BinarySource::Missing);
        assert!(!missing.is_available());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ignores_invalid_env_override_and_falls_back() {
        let root = temp_dir("fallback");
        let name = executable_filename("ffprobe");
        let managed_dir = root.join("managed");
        let managed_bin = managed_dir.join(&name);
        fs::create_dir_all(&managed_dir).unwrap();
        fs::write(&managed_bin, b"bin").unwrap();

        let r = resolve_binary_with(
            "ffprobe",
            Some("/does/not/exist/ffprobe"),
            Some(&root),
            Some(&managed_dir),
            None,
        );
        assert_eq!(r.source, BinarySource::AppManaged);
        assert!(r.is_available());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn validates_allowed_https_hosts_strictly() {
        assert!(is_allowed_ffmpeg_download_url(
            "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256"
        ));
        assert!(is_allowed_ffmpeg_download_url(
            "https://objects.githubusercontent.com/some/path/ffmpeg.zip"
        ));
        assert!(is_allowed_ffmpeg_download_url(
            "https://release-assets.githubusercontent.com/path/ffmpeg.zip"
        ));
        assert!(!is_allowed_ffmpeg_download_url(
            "http://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg.zip"
        ));
        assert!(!is_allowed_ffmpeg_download_url("https://evil.example.com/ffmpeg.zip"));
        assert!(!is_allowed_ffmpeg_download_url("https://user:pass@github.com/foo.zip"));
        assert!(!is_allowed_ffmpeg_download_url("https://evil.com\\@github.com/foo.zip"));
    }

    #[test]
    fn verifies_sha256_and_rejects_mismatch() {
        let payload = b"vjexa-test-ffmpeg-payload";
        let actual_hex = compute_sha256_hex(payload);
        assert!(verify_sha256_hex(payload, &actual_hex).is_ok());
        assert!(verify_sha256_hex(payload, &actual_hex.to_ascii_uppercase()).is_ok());

        let wrong_hex = "0".repeat(64);
        let err = verify_sha256_hex(payload, &wrong_hex).unwrap_err();
        assert!(err.contains("mismatch"));
        assert!(verify_sha256_hex(payload, "not-a-valid-hash").is_err());
    }

    #[test]
    fn selects_static_lgpl_win64_archive_from_checksums() {
        let hash_gpl = "a".repeat(64);
        let hash_shared = "b".repeat(64);
        let hash_lgpl7 = "c".repeat(64);
        let hash_master = "d".repeat(64);
        let manifest = format!(
            "{}  ffmpeg-n7.1-latest-win64-gpl-7.1.zip\n\
             {}  ffmpeg-n7.1-latest-win64-lgpl-shared-7.1.zip\n\
             {} *ffmpeg-master-latest-win64-lgpl.zip\n\
             {}  ffmpeg-n7.1-latest-win64-lgpl-7.1.zip\n",
            hash_gpl, hash_shared, hash_master, hash_lgpl7
        );
        let selected = select_lgpl_win64_from_checksums(&manifest).expect("should select lgpl");
        assert_eq!(selected.0, "ffmpeg-n7.1-latest-win64-lgpl-7.1.zip");
        assert_eq!(selected.1, hash_lgpl7);
        assert_eq!(
            parse_checksum_for_asset(&manifest, "ffmpeg-master-latest-win64-lgpl.zip"),
            Some(hash_master)
        );
    }

    #[test]
    fn rejects_zip_slip_and_extracts_only_allowed_ffmpeg_files() {
        let root = temp_dir("zipslip");
        let bad_zip = root.join("bad.zip");
        let bad_bytes = build_zip_bytes(&[
            ("../escape.exe", b"evil"),
            ("ffmpeg-n7.1/bin/ffmpeg.exe", b"ok"),
            ("ffmpeg-n7.1/bin/ffprobe.exe", b"ok"),
        ]);
        fs::write(&bad_zip, &bad_bytes).unwrap();
        let err = extract_ffmpeg_binaries_from_zip(&bad_zip, &root.join("out_bad")).unwrap_err();
        assert!(err.contains("Unsafe archive entry"));
        assert!(!root.join("escape.exe").exists());

        assert!(!is_safe_archive_entry_path("/etc/passwd"));
        assert!(!is_safe_archive_entry_path("C:/Windows/System32/cmd.exe"));
        assert!(!is_safe_archive_entry_path("dir\\..\\evil.exe"));
        assert!(!is_safe_archive_entry_path("a\0b"));
        assert!(is_safe_archive_entry_path("ffmpeg-n7.1/bin/ffmpeg.exe"));

        let good_zip = root.join("good.zip");
        let good_bytes = build_zip_bytes(&[
            ("ffmpeg-n7.1/bin/ffmpeg.exe", b"FAKE_FFMPEG"),
            ("ffmpeg-n7.1/bin/ffprobe.exe", b"FAKE_FFPROBE"),
            ("ffmpeg-n7.1/bin/ffplay.exe", b"IGNORED"),
            ("ffmpeg-n7.1/LICENSE.txt", b"LGPL-2.1"),
            ("ffmpeg-n7.1/extra.dll", b"IGNORED"),
        ]);
        fs::write(&good_zip, &good_bytes).unwrap();
        let dest = root.join("out_good");
        let res = extract_ffmpeg_binaries_from_zip(&good_zip, &dest).expect("should extract");
        assert!(Path::new(&res.ffmpeg_path).is_file());
        assert!(Path::new(&res.ffprobe_path).is_file());
        assert!(res.license_path.is_some());
        assert!(!dest.join("ffplay.exe").exists());
        assert!(!dest.join("extra.dll").exists());

        let _ = fs::remove_dir_all(&root);
    }
}
