//! External Windows Video I/O interop seams: **Spout2** (DXGI shared handle)
//! and **NDI** (optional dynamic runtime DLL loader).
//!
//! - Disabled by default; never bundles proprietary NDI SDK binaries.
//! - Compiles cleanly on non-Windows targets and default CI builds without
//!   enabling `--features spout` or `--features ndi`.
//! - Never silently claims an external output is streaming when the SDK feature
//!   or user-installed runtime DLL is missing.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// User-configured external video I/O toggles (all off by default).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalVideoIoConfig {
    pub spout_sender_enabled: bool,
    pub spout_sender_name: String,
    pub ndi_sender_enabled: bool,
    pub ndi_sender_name: String,
}

impl Default for ExternalVideoIoConfig {
    fn default() -> Self {
        Self {
            spout_sender_enabled: false,
            spout_sender_name: "VJexa Output".to_string(),
            ndi_sender_enabled: false,
            ndi_sender_name: "VJexa Output".to_string(),
        }
    }
}

/// Honest status snapshot for Spout2 and NDI senders.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalVideoIoStatus {
    pub spout_compiled: bool,
    pub spout_active: bool,
    pub spout_sender_name: String,
    pub ndi_compiled: bool,
    pub ndi_runtime_found: bool,
    pub ndi_runtime_path: Option<String>,
    pub ndi_active: bool,
    pub ndi_sender_name: String,
}

pub const fn is_spout_compiled() -> bool {
    cfg!(all(windows, feature = "spout"))
}

pub const fn is_ndi_compiled() -> bool {
    cfg!(all(windows, feature = "ndi"))
}

/// Sanitizes a Spout2 or NDI stream name (ASCII/UTF-8 safe, non-empty, <= 64 chars).
pub fn sanitize_sender_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Discovers a user-installed NDI runtime DLL without bundling SDK binaries.
pub fn locate_ndi_runtime_dll() -> Option<PathBuf> {
    let dll_name = if cfg!(windows) {
        "Processing.NDI.Lib.x64.dll"
    } else {
        return None;
    };

    for env_var in ["NDI_RUNTIME_DIR_V6", "NDI_RUNTIME_DIR_V5", "NDI_RUNTIME_DIR_V4"] {
        if let Some(dir) = std::env::var_os(env_var) {
            let candidate = Path::new(&dir).join(dll_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let fallbacks = [
        r"C:\Program Files\NDI\NDI 6 Runtime\v6",
        r"C:\Program Files\NDI\NDI 5 Runtime\v5",
    ];
    for dir in fallbacks {
        let candidate = Path::new(dir).join(dll_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Builds an honest status snapshot for the supplied config.
pub fn query_external_io_status(cfg: &ExternalVideoIoConfig) -> ExternalVideoIoStatus {
    let ndi_path = locate_ndi_runtime_dll();
    let spout_name = sanitize_sender_name(&cfg.spout_sender_name, "VJexa Output");
    let ndi_name = sanitize_sender_name(&cfg.ndi_sender_name, "VJexa Output");
    ExternalVideoIoStatus {
        spout_compiled: is_spout_compiled(),
        spout_active: false,
        spout_sender_name: spout_name,
        ndi_compiled: is_ndi_compiled(),
        ndi_runtime_found: ndi_path.is_some(),
        ndi_runtime_path: ndi_path.map(|p| p.to_string_lossy().into_owned()),
        ndi_active: false,
        ndi_sender_name: ndi_name,
    }
}

#[cfg(all(windows, feature = "spout"))]
pub mod spout_win {
    //! DXGI shared-handle Spout2 sender activation seam.
    //! Intended to publish the final D3D11 backbuffer texture handle without
    //! CPU readback once validated on Windows CI + Spout2 receiver app.

    pub fn try_share_dxgi_handle(_sender_name: &str) -> Result<(), String> {
        Err("Spout2 sender binding awaits Windows SDK validation".to_string())
    }
}

#[cfg(all(windows, feature = "ndi"))]
pub mod ndi_win {
    //! Dynamic `LoadLibraryW` NDI sender seam (no static proprietary SDK link).

    use super::locate_ndi_runtime_dll;

    pub fn check_runtime_available() -> bool {
        locate_ndi_runtime_dll().is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_disabled_and_names_are_sanitized() {
        let cfg = ExternalVideoIoConfig::default();
        assert!(!cfg.spout_sender_enabled);
        assert!(!cfg.ndi_sender_enabled);
        assert_eq!(sanitize_sender_name("   \n\t ", "Fallback"), "Fallback");
        assert_eq!(sanitize_sender_name("Stage\0 Main ", "Fallback"), "Stage Main");
        assert_eq!(sanitize_sender_name(&"A".repeat(100), "Fallback").len(), 64);
    }

    #[test]
    fn status_is_honest_when_features_disabled() {
        let st = query_external_io_status(&ExternalVideoIoConfig::default());
        assert!(!st.spout_active);
        assert!(!st.ndi_active);
        assert_eq!(st.spout_sender_name, "VJexa Output");
    }
}
