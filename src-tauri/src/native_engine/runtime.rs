//! Runtime discovery for bundled FFmpeg and ffprobe executables.
//!
//! Checks explicit environment overrides first, then Tauri v2 bundled resource
//! directories next to the VJexa executable (so Windows users never need a global
//! FFmpeg install), and finally falls back to system `PATH`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FFMPEG_ENV_OVERRIDE: &str = "VJEXA_FFMPEG_PATH";
pub const FFPROBE_ENV_OVERRIDE: &str = "VJEXA_FFPROBE_PATH";

/// Origin where a resolved FFmpeg/ffprobe binary was discovered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BinarySource {
    EnvOverride,
    BundledResource,
    SystemPath,
    Missing,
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

/// Resolves `ffmpeg` and `ffprobe` for the current host process.
pub fn discover_runtime_tools() -> RuntimeToolPaths {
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
            path_var.as_deref(),
        ),
        ffprobe: resolve_binary_with(
            "ffprobe",
            ffprobe_env.as_deref(),
            exe_dir.as_deref(),
            path_var.as_deref(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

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

    #[test]
    fn prefers_env_override_then_bundled_then_system_path() {
        let root = temp_dir("priority");
        let name = executable_filename("ffmpeg");
        let env_bin = root.join("custom").join(&name);
        let bundled_dir = root.join("exe");
        let bundled_bin = bundled_dir.join("resources").join("ffmpeg").join(&name);
        let path_dir = root.join("sysbin");
        let path_bin = path_dir.join(&name);

        fs::create_dir_all(env_bin.parent().unwrap()).unwrap();
        fs::create_dir_all(bundled_bin.parent().unwrap()).unwrap();
        fs::create_dir_all(&path_dir).unwrap();
        fs::write(&env_bin, b"bin").unwrap();
        fs::write(&bundled_bin, b"bin").unwrap();
        fs::write(&path_bin, b"bin").unwrap();

        let env_str = env_bin.to_string_lossy().to_string();
        let path_str = path_dir.to_string_lossy().to_string();

        let r1 = resolve_binary_with(
            "ffmpeg",
            Some(&env_str),
            Some(&bundled_dir),
            Some(&path_str),
        );
        assert_eq!(r1.source, BinarySource::EnvOverride);

        let r2 = resolve_binary_with("ffmpeg", None, Some(&bundled_dir), Some(&path_str));
        assert_eq!(r2.source, BinarySource::BundledResource);

        let empty_dir = root.join("empty");
        fs::create_dir_all(&empty_dir).unwrap();
        let r3 = resolve_binary_with("ffmpeg", None, Some(&empty_dir), Some(&path_str));
        assert_eq!(r3.source, BinarySource::SystemPath);

        let r4 = resolve_binary_with("ffmpeg", None, Some(&empty_dir), None);
        assert_eq!(r4.source, BinarySource::Missing);
        assert!(!r4.is_available());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ignores_invalid_env_override_and_falls_back() {
        let root = temp_dir("fallback");
        let name = executable_filename("ffprobe");
        let bundled_bin = root.join("ffmpeg").join(&name);
        fs::create_dir_all(bundled_bin.parent().unwrap()).unwrap();
        fs::write(&bundled_bin, b"bin").unwrap();

        let r = resolve_binary_with("ffprobe", Some("/does/not/exist/ffprobe"), Some(&root), None);
        assert_eq!(r.source, BinarySource::BundledResource);
        assert!(r.is_available());

        let _ = fs::remove_dir_all(&root);
    }
}
