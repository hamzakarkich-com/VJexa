#[allow(dead_code)]
mod native_engine;
mod playback;

use base64::Engine as _;
use native_engine::decoder::{DecoderCommand, DecoderStatus};
use native_engine::{EngineBackend, NativeEngineManager, NativeEngineStatus};
use playback::{EngineSnapshot, PlaybackState};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
use walkdir::WalkDir;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const VIDEO_EXTS: &[&str] = &["mp4", "mov", "avi", "mkv", "webm", "wmv", "m4v"];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp", "gif"];
const SCENE_SYNC_EVENT: &str = "vjexa-scene-sync";
const MAX_PROJECT_BYTES: u64 = 50 * 1024 * 1024;
const MAX_SCAN_ENTRIES: usize = 10_000;
const ALLOWED_UPDATER_HOSTS: &[&str] = &[
    "github.com",
    "api.github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
];

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Serialize)]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    #[serde(rename = "scaleFactor")]
    pub scale_factor: f64,
    #[serde(rename = "isPrimary")]
    pub is_primary: bool,
}

#[derive(Debug, Serialize)]
pub struct NativeMediaEntry {
    pub path: String,
    pub name: String,
    pub folder: String,
    pub extension: String,
    pub media_type: String,
    pub size_bytes: u64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NativeProbeResult {
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub codec: Option<String>,
    pub has_audio: bool,
}

#[derive(Debug, Serialize)]
pub struct EngineCapabilitiesResult {
    pub ffmpeg_available: bool,
    pub ffmpeg_version: Option<String>,
    pub ffprobe_available: bool,
    pub ffprobe_version: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UpdaterStatusResult {
    pub configured: bool,
    pub endpoint: Option<String>,
    pub current_version: String,
    pub reason: Option<String>,
}

fn is_allowed_https_updater_url(raw: &str) -> bool {
    let Some(rest) = raw.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(&['/', '?', '#'][..]).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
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
    ALLOWED_UPDATER_HOSTS.contains(&host.to_ascii_lowercase().as_str())
}

fn read_updater_config(app: &AppHandle) -> (bool, Option<String>, Option<String>) {
    let plugins = &app.config().plugins.0;
    let Some(updater) = plugins.get("updater") else {
        return (
            false,
            None,
            Some("Updater plugin configuration is missing from tauri.conf.json.".into()),
        );
    };
    let pubkey = updater
        .get("pubkey")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let endpoints: Vec<String> = updater
        .get("endpoints")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .collect()
        })
        .unwrap_or_default();
    let first_endpoint = endpoints.first().cloned();

    if pubkey.is_empty() {
        return (
            false,
            first_endpoint,
            Some("Update signing public key is not configured for this build.".into()),
        );
    }
    if endpoints.is_empty() {
        return (
            false,
            None,
            Some("No HTTPS updater endpoint is configured.".into()),
        );
    }
    for url in &endpoints {
        if !is_allowed_https_updater_url(url) {
            return (
                false,
                Some(url.clone()),
                Some("Updater endpoint must use HTTPS on an allowed GitHub host.".into()),
            );
        }
    }

    (true, first_endpoint, None)
}

#[tauri::command]
fn get_updater_status(app: AppHandle) -> UpdaterStatusResult {
    let (configured, endpoint, reason) = read_updater_config(&app);
    UpdaterStatusResult {
        configured,
        endpoint,
        current_version: app.package_info().version.to_string(),
        reason,
    }
}

fn hidden_command(program: &str) -> Command {
    #[cfg(windows)]
    {
        // Prevent console window flicker over live VJ output on Windows
        let mut cmd = Command::new(program);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(not(windows))]
    {
        Command::new(program)
    }
}

fn classify_extension(path: &Path) -> Option<(&'static str, String)> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    if VIDEO_EXTS.contains(&ext.as_str()) {
        Some(("video", format!(".{}", ext)))
    } else if IMAGE_EXTS.contains(&ext.as_str()) {
        Some(("image", format!(".{}", ext)))
    } else {
        None
    }
}

fn validate_json_path(file_path: &str) -> Result<PathBuf, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("Project file path cannot be empty.".into());
    }
    let path = PathBuf::from(trimmed);
    let is_json = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("json"))
        .unwrap_or(false);
    if !is_json {
        return Err("Project file must have a .json extension.".into());
    }
    Ok(path)
}

fn probe_tool_version(program: &str) -> (bool, Option<String>) {
    match hidden_command(program).arg("-version").output() {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            let first = text.lines().next().map(|l| l.trim().to_string());
            (true, first)
        }
        _ => (false, None),
    }
}

#[tauri::command]
async fn check_engine_capabilities() -> Result<EngineCapabilitiesResult, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let (ffmpeg_available, ffmpeg_version) = probe_tool_version("ffmpeg");
        let (ffprobe_available, ffprobe_version) = probe_tool_version("ffprobe");
        EngineCapabilitiesResult {
            ffmpeg_available,
            ffmpeg_version,
            ffprobe_available,
            ffprobe_version,
        }
    })
    .await
    .map_err(|e| format!("Capability probe task failed: {}", e))
}

#[tauri::command]
fn list_monitors(app: AppHandle) -> Result<Vec<MonitorInfo>, String> {
    let primary_key = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            (pos.x, pos.y, size.width, size.height, m.name().cloned())
        });

    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Failed to enumerate monitors: {}", e))?;

    let result = monitors
        .into_iter()
        .enumerate()
        .map(|(idx, m)| {
            let raw_name = m.name().cloned();
            let name = raw_name
                .clone()
                .unwrap_or_else(|| format!("Display {}", idx + 1));
            let pos = m.position();
            let size = m.size();
            let key = (pos.x, pos.y, size.width, size.height, raw_name);
            let is_primary = primary_key.as_ref() == Some(&key);
            MonitorInfo {
                id: format!("monitor_{}", idx),
                name,
                width: size.width,
                height: size.height,
                x: pos.x,
                y: pos.y,
                scale_factor: m.scale_factor(),
                is_primary,
            }
        })
        .collect();

    Ok(result)
}

#[tauri::command]
async fn open_output_window(
    app: AppHandle,
    monitor_id: String,
    width: u32,
    height: u32,
    fullscreen: bool,
) -> Result<(), String> {
    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Could not read monitors: {}", e))?;

    let selected_idx = monitor_id
        .strip_prefix("monitor_")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);

    let target = monitors.get(selected_idx).or_else(|| monitors.first());

    // Reuse existing output window cleanly instead of racing destroy/create in WebView2
    if let Some(existing) = app.get_webview_window("output") {
        let _ = existing.unminimize();
        let _ = existing.set_fullscreen(false);
        if let Some(mon) = target {
            let pos = mon.position();
            let size = mon.size();
            let _ = existing.set_position(PhysicalPosition::new(pos.x, pos.y));
            let _ = existing.set_size(PhysicalSize::new(size.width, size.height));
        } else {
            let _ = existing.set_size(PhysicalSize::new(width.max(320), height.max(180)));
        }
        existing
            .show()
            .map_err(|e| format!("Failed to show output window: {}", e))?;
        let _ = existing.set_focus();
        if fullscreen {
            let _ = existing.set_fullscreen(true);
        }
        let _ = existing.set_always_on_top(true);
        return Ok(());
    }

    // Use plain "index.html" (no "?window=output" query string, which breaks embedded
    // asset resolution on Windows Tauri v2 and causes a blank white WebView2 window).
    // Running inside an `async fn` command keeps WebviewWindowBuilder::build() off the
    // main UI thread, preventing the documented Windows WebView2 deadlock.
    let mut builder = WebviewWindowBuilder::new(
        &app,
        "output",
        WebviewUrl::App("index.html".into()),
    )
    .initialization_script("window.__VJEXA_WINDOW__ = 'output';")
    .title("VJexa Output")
    .background_color(Color(0, 0, 0, 255))
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .visible(false);

    let app_handle = app.clone();
    let win = if let Some(mon) = target {
        let pos = mon.position();
        let size = mon.size();
        let scale = mon.scale_factor().max(0.5);
        builder = builder
            .position(pos.x as f64 / scale, pos.y as f64 / scale)
            .inner_size(size.width as f64 / scale, size.height as f64 / scale);

        let win = builder
            .build()
            .map_err(|e| format!("Failed to create output window: {}", e))?;

        let _ = win.set_position(PhysicalPosition::new(pos.x, pos.y));
        let _ = win.set_size(PhysicalSize::new(size.width, size.height));
        win.show()
            .map_err(|e| format!("Failed to show output window: {}", e))?;
        let _ = win.set_focus();
        if fullscreen {
            let _ = win.set_fullscreen(true);
        }
        let _ = win.set_always_on_top(true);
        win
    } else {
        let win = builder
            .inner_size(width.max(320) as f64, height.max(180) as f64)
            .build()
            .map_err(|e| format!("Failed to create output window: {}", e))?;
        win.show()
            .map_err(|e| format!("Failed to show output window: {}", e))?;
        let _ = win.set_focus();
        if fullscreen {
            let _ = win.set_fullscreen(true);
        }
        let _ = win.set_always_on_top(true);
        win
    };

    // Keep main window outputOpen state synced even if closed via Alt+F4 or Task Manager
    win.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let _ = tauri::Emitter::emit(
                &app_handle,
                SCENE_SYNC_EVENT,
                serde_json::json!({ "type": "OUTPUT_CLOSED" }),
            );
        }
    });

    Ok(())
}

#[tauri::command]
fn close_output_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("output") {
        win.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn normalize_cli_media_arg(file_path: &str) -> String {
    let path = Path::new(file_path);
    if path.is_relative() && file_path.starts_with('-') {
        format!("./{}", file_path)
    } else {
        file_path.to_string()
    }
}

#[tauri::command]
async fn scan_media_folder(folder_path: String) -> Result<Vec<NativeMediaEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&folder_path);
        if !root.is_dir() {
            return Err("Selected path is not a directory.".into());
        }

        let mut entries = Vec::new();
        for entry in WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            if let Some((media_type, extension)) = classify_extension(path) {
                let name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Untitled")
                    .to_string();
                let folder = path
                    .parent()
                    .and_then(|p| p.file_name())
                    .and_then(|s| s.to_str())
                    .unwrap_or("Imported")
                    .to_string();
                let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                entries.push(NativeMediaEntry {
                    path: path.to_string_lossy().to_string(),
                    name,
                    folder,
                    extension,
                    media_type: media_type.to_string(),
                    size_bytes,
                });
                if entries.len() >= MAX_SCAN_ENTRIES {
                    break;
                }
            }
        }

        entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(entries)
    })
    .await
    .map_err(|e| format!("Folder scan task failed: {}", e))?
}

#[tauri::command]
async fn probe_media(file_path: String) -> Result<NativeProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&file_path);
        if !path.is_file() {
            return Err("Media file does not exist.".into());
        }
        let safe_arg = normalize_cli_media_arg(&file_path);

        let output = hidden_command("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration:stream=codec_name,codec_type,width,height",
                "-of",
                "json",
                &safe_arg,
            ])
            .output()
            .map_err(|e| format!("ffprobe unavailable: {}", e))?;

        if !output.status.success() {
            return Err("ffprobe failed to inspect media file".into());
        }

        let parsed: serde_json::Value =
            serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;

        let mut width = 0u32;
        let mut height = 0u32;
        let mut codec: Option<String> = None;
        let mut has_audio = false;

        if let Some(streams) = parsed.get("streams").and_then(|v| v.as_array()) {
            for s in streams {
                match s.get("codec_type").and_then(|v| v.as_str()) {
                    Some("video") if width == 0 => {
                        width = s.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                        height = s.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                        codec = s.get("codec_name").and_then(|v| v.as_str()).map(|x| x.to_string());
                    }
                    Some("audio") => has_audio = true,
                    _ => {}
                }
            }
        }

        let duration_sec = parsed
            .get("format")
            .and_then(|f| f.get("duration"))
            .and_then(|d| d.as_str())
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(0.0);

        Ok(NativeProbeResult {
            width,
            height,
            duration_sec,
            codec,
            has_audio,
        })
    })
    .await
    .map_err(|e| format!("Media probe task failed: {}", e))?
}

fn run_ffmpeg_thumbnail(safe_file_arg: &str, seek_sec: &str) -> Result<Vec<u8>, String> {
    let output = hidden_command("ffmpeg")
        .args([
            "-v",
            "error",
            "-ss",
            seek_sec,
            "-i",
            safe_file_arg,
            "-frames:v",
            "1",
            "-vf",
            "scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2:black",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-",
        ])
        .output()
        .map_err(|e| format!("ffmpeg unavailable: {}", e))?;

    if !output.status.success() || output.stdout.is_empty() {
        return Err("ffmpeg could not extract thumbnail frame".into());
    }
    Ok(output.stdout)
}

#[tauri::command]
async fn generate_thumbnail(file_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&file_path);
        if !path.is_file() {
            return Err("Media file does not exist.".into());
        }
        if classify_extension(path).is_none() {
            return Err("Unsupported media file type.".into());
        }
        let safe_arg = normalize_cli_media_arg(&file_path);

        // Try frame at 1s first, then fall back to frame 0s for short clips (< 1s)
        let bytes = run_ffmpeg_thumbnail(&safe_arg, "1")
            .or_else(|_| run_ffmpeg_thumbnail(&safe_arg, "0"))?;

        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(format!("data:image/jpeg;base64,{}", b64))
    })
    .await
    .map_err(|e| format!("Thumbnail task failed: {}", e))?
}

#[tauri::command]
fn check_files_exist(paths: Vec<String>) -> HashMap<String, bool> {
    paths
        .into_iter()
        .map(|p| {
            let exists = Path::new(&p).is_file();
            (p, exists)
        })
        .collect()
}

fn write_temp_file_synced(tmp: &Path, contents: &[u8]) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(tmp)
        .map_err(|e| format!("Write failed: {}", e))?;

    let write_res = (|| -> std::io::Result<()> {
        file.write_all(contents)?;
        file.sync_all()?;
        Ok(())
    })();

    drop(file);
    if let Err(e) = write_res {
        let _ = fs::remove_file(tmp);
        return Err(format!("Write failed: {}", e));
    }
    Ok(())
}

#[cfg(not(windows))]
fn sync_parent_dir(target: &Path) {
    if let Some(parent) = target.parent() {
        let dir_path = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        if let Ok(dir) = fs::File::open(dir_path) {
            let _ = dir.sync_all();
        }
    }
}

#[cfg(windows)]
fn sync_parent_dir(_target: &Path) {
    // Directory fsync is not generally supported via File::open on Windows NTFS;
    // the temporary file itself is flushed via file.sync_all() before rename.
}

/// Replaces `target` with `tmp` using a backup file so existing data is never
/// silently lost if the final rename fails. Separated for deterministic testing
/// across both Linux and Windows.
#[cfg(any(windows, test))]
fn replace_with_backup<F>(
    tmp: &Path,
    target: &Path,
    backup: &Path,
    mut rename_fn: F,
) -> Result<(), String>
where
    F: FnMut(&Path, &Path) -> std::io::Result<()>,
{
    if let Err(bak_err) = rename_fn(target, backup) {
        let _ = fs::remove_file(tmp);
        return Err(format!("Atomic backup failed: {}", bak_err));
    }

    match rename_fn(tmp, target) {
        Ok(()) => {
            let _ = fs::remove_file(backup);
            Ok(())
        }
        Err(retry_err) => {
            let _ = fs::remove_file(tmp);
            match rename_fn(backup, target) {
                Ok(()) => Err(format!(
                    "Atomic rename failed (original file restored): {}",
                    retry_err
                )),
                Err(restore_err) => Err(format!(
                    "Atomic rename failed ({}) and backup restoration failed ({}). Original data is preserved at: {}",
                    retry_err,
                    restore_err,
                    backup.display()
                )),
            }
        }
    }
}

fn save_file_atomic(target: &Path, contents: &str) -> Result<(), String> {
    if target.is_dir() {
        return Err("Atomic rename failed: target path is a directory.".into());
    }

    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create directory: {}", e))?;
        }
    }

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file.json");
    let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let tmp = target.with_file_name(format!(".{}.{}.{}.tmp", file_name, pid, seq));

    write_temp_file_synced(&tmp, contents.as_bytes())?;

    if let Err(_err) = fs::rename(&tmp, target) {
        // Backup-preserving Windows rename fallback so the original file is never lost on failure
        #[cfg(windows)]
        {
            if target.is_file() {
                let backup = target.with_file_name(format!(".{}.{}.{}.bak", file_name, pid, seq));
                replace_with_backup(&tmp, target, &backup, |from, to| fs::rename(from, to))?;
            } else if target.is_dir() {
                let _ = fs::remove_file(&tmp);
                return Err("Atomic rename failed: target path is a directory.".into());
            } else if let Err(retry_err) = fs::rename(&tmp, target) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("Atomic rename failed: {}", retry_err));
            }
        }
        #[cfg(not(windows))]
        {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Atomic rename failed: {}", _err));
        }
    }

    sync_parent_dir(target);
    Ok(())
}

fn save_project_file_atomic(file_path: &str, contents: &str) -> Result<(), String> {
    let target = validate_json_path(file_path)?;
    save_file_atomic(&target, contents)
}

#[tauri::command]
fn save_project_file(file_path: String, contents: String) -> Result<(), String> {
    save_project_file_atomic(&file_path, &contents)
}

#[tauri::command]
fn load_project_file(file_path: String) -> Result<String, String> {
    let path = validate_json_path(&file_path)?;
    if !path.is_file() {
        return Err("Project file does not exist.".into());
    }
    let meta = fs::metadata(&path).map_err(|e| format!("Could not stat project: {}", e))?;
    if meta.len() > MAX_PROJECT_BYTES {
        return Err("Project file exceeds the 50 MB safety limit.".into());
    }
    fs::read_to_string(&path).map_err(|e| format!("Could not read project: {}", e))
}

fn prefs_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Could not resolve config directory: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("preferences.json"))
}

#[tauri::command]
fn save_preferences(app: AppHandle, contents: String) -> Result<(), String> {
    let path = prefs_path(&app)?;
    save_file_atomic(&path, &contents)
}

#[tauri::command]
fn load_preferences(app: AppHandle) -> Result<Option<String>, String> {
    let path = prefs_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
fn sync_engine_snapshot(
    app: AppHandle,
    state: tauri::State<'_, PlaybackState>,
    native: tauri::State<'_, NativeEngineManager>,
    snapshot: EngineSnapshot,
) -> Result<(), String> {
    let sanitized = snapshot.sanitized();
    native.sync_snapshot_state(&sanitized);
    {
        let mut guard = state.0.lock().map_err(|_| "State lock poisoned")?;
        *guard = sanitized.clone();
    }
    let _ = app.emit(SCENE_SYNC_EVENT, sanitized);
    Ok(())
}

#[tauri::command]
async fn get_native_engine_status(
    state: tauri::State<'_, NativeEngineManager>,
    refresh_probe: Option<bool>,
) -> Result<NativeEngineStatus, String> {
    if refresh_probe.unwrap_or(false) {
        let probe = tauri::async_runtime::spawn_blocking(
            native_engine::decoder::probe_ffmpeg_hwaccels,
        )
        .await
        .map_err(|e| format!("Native engine probe task failed: {}", e))?;
        state.set_ffmpeg_probe(probe)?;
    }
    state.status(false)
}

#[tauri::command]
fn set_preferred_media_backend(
    state: tauri::State<'_, NativeEngineManager>,
    backend: EngineBackend,
) -> Result<NativeEngineStatus, String> {
    state.set_preferred_backend(backend)
}

#[tauri::command]
fn native_engine_open(
    state: tauri::State<'_, NativeEngineManager>,
    path: String,
    prefer_hw: Option<bool>,
    autoplay: Option<bool>,
    loop_enabled: Option<bool>,
) -> Result<DecoderStatus, String> {
    state.open_media(
        path,
        prefer_hw,
        autoplay.unwrap_or(false),
        loop_enabled.unwrap_or(false),
    )
}

#[tauri::command]
fn native_engine_control(
    state: tauri::State<'_, NativeEngineManager>,
    command: DecoderCommand,
) -> Result<DecoderStatus, String> {
    state.control_playback(command)
}

#[tauri::command]
fn native_engine_decoder_status(
    state: tauri::State<'_, NativeEngineManager>,
) -> Result<DecoderStatus, String> {
    state.decoder_status()
}

#[tauri::command]
fn native_engine_runtime_info(
    state: tauri::State<'_, NativeEngineManager>,
) -> native_engine::runtime::RuntimeToolPaths {
    state.runtime_tools()
}

#[tauri::command]
fn native_renderer_open_output(
    app: AppHandle,
    state: tauri::State<'_, NativeEngineManager>,
    monitor_id: String,
    width: Option<u32>,
    height: Option<u32>,
    fullscreen: Option<bool>,
) -> Result<native_engine::d3d11_backend::NativeRendererStatus, String> {
    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Could not read monitors: {}", e))?;
    let selected_idx = monitor_id
        .strip_prefix("monitor_")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let target = monitors.get(selected_idx).or_else(|| monitors.first());
    let (x, y, w, h) = if let Some(mon) = target {
        let pos = mon.position();
        let size = mon.size();
        (pos.x, pos.y, size.width.max(320), size.height.max(180))
    } else {
        (0, 0, width.unwrap_or(1920).max(320), height.unwrap_or(1080).max(180))
    };
    state.open_native_output(x, y, w, h, fullscreen.unwrap_or(true))
}

#[tauri::command]
fn native_renderer_close_output(
    state: tauri::State<'_, NativeEngineManager>,
) -> Result<native_engine::d3d11_backend::NativeRendererStatus, String> {
    state.close_native_output()
}

#[tauri::command]
fn native_renderer_status(
    state: tauri::State<'_, NativeEngineManager>,
) -> Result<native_engine::d3d11_backend::NativeRendererStatus, String> {
    state.native_renderer_status()
}

#[tauri::command]
fn native_renderer_set_blackout(
    state: tauri::State<'_, NativeEngineManager>,
    enabled: bool,
) -> Result<(), String> {
    state.set_native_blackout(enabled)
}

#[tauri::command]
fn native_renderer_set_fit(
    state: tauri::State<'_, NativeEngineManager>,
    cover: bool,
) -> Result<(), String> {
    state.set_native_fit_cover(cover)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(PlaybackState::new())
        .manage(NativeEngineManager::from_env())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = builder.setup(|app| {
        let (configured, _, _) = read_updater_config(app.handle());
        if configured {
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
        }
        Ok(())
    });

    builder
        .invoke_handler(tauri::generate_handler![
            check_engine_capabilities,
            get_updater_status,
            list_monitors,
            open_output_window,
            close_output_window,
            scan_media_folder,
            probe_media,
            generate_thumbnail,
            check_files_exist,
            save_project_file,
            load_project_file,
            save_preferences,
            load_preferences,
            sync_engine_snapshot,
            get_native_engine_status,
            set_preferred_media_backend,
            native_engine_open,
            native_engine_control,
            native_engine_decoder_status,
            native_engine_runtime_info,
            native_renderer_open_output,
            native_renderer_close_output,
            native_renderer_status,
            native_renderer_set_blackout,
            native_renderer_set_fit,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VJexa desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_extension_recognizes_media_types() {
        assert_eq!(
            classify_extension(Path::new("loop.MP4")),
            Some(("video", ".mp4".to_string()))
        );
        assert_eq!(
            classify_extension(Path::new("clip.m4v")),
            Some(("video", ".m4v".to_string()))
        );
        assert_eq!(
            classify_extension(Path::new("still.PNG")),
            Some(("image", ".png".to_string()))
        );
        assert_eq!(classify_extension(Path::new("notes.txt")), None);
        assert_eq!(classify_extension(Path::new("noext")), None);
    }

    #[test]
    fn validate_json_path_rejects_invalid_targets() {
        assert!(validate_json_path("").is_err());
        assert!(validate_json_path("   ").is_err());
        assert!(validate_json_path("show.exe").is_err());
        assert!(validate_json_path("C:\\shows\\live.JSON").is_ok());
    }

    fn unique_test_dir(label: &str) -> PathBuf {
        let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "vjexa_test_{}_{}_{}",
            label,
            std::process::id(),
            seq
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("failed to create test dir");
        dir
    }

    fn count_tmp_files(dir: &Path) -> usize {
        fs::read_dir(dir)
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok())
                    .filter(|e| {
                        e.file_name()
                            .to_str()
                            .map(|n| n.ends_with(".tmp"))
                            .unwrap_or(false)
                    })
                    .count()
            })
            .unwrap_or(0)
    }

    #[test]
    fn save_project_file_atomic_creates_and_overwrites() {
        let dir = unique_test_dir("atomic_create");
        let file = dir.join("nested").join("show.json");
        let path_str = file.to_string_lossy().to_string();

        save_project_file_atomic(&path_str, "{\"version\":2}").expect("initial save failed");
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\"version\":2}");

        save_project_file_atomic(&path_str, "{\"version\":2,\"updated\":true}")
            .expect("overwrite failed");
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "{\"version\":2,\"updated\":true}"
        );
        assert_eq!(count_tmp_files(file.parent().unwrap()), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_file_atomic_cleans_temp_file_on_rename_failure_and_preserves_dir() {
        let dir = unique_test_dir("atomic_dir_target");
        // Using a directory path as target forces fs::rename(file, dir) to fail on Windows & Unix
        let target_dir = dir.join("locked.json");
        fs::create_dir_all(&target_dir).unwrap();

        let err = save_file_atomic(&target_dir, "{\"new\":true}").unwrap_err();
        assert!(
            err.contains("Atomic rename failed") || err.contains("Atomic backup failed"),
            "unexpected error: {}",
            err
        );
        assert_eq!(count_tmp_files(&dir), 0);
        assert!(target_dir.is_dir());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_temp_file_synced_removes_temp_on_create_new_collision() {
        let dir = unique_test_dir("atomic_write_fail");
        let existing_dir_as_tmp = dir.join("collision.tmp");
        fs::create_dir_all(&existing_dir_as_tmp).unwrap();

        let err = write_temp_file_synced(&existing_dir_as_tmp, b"data").unwrap_err();
        assert!(err.contains("Write failed"), "unexpected error: {}", err);

        let missing_parent_tmp = dir.join("no_such_dir").join("file.tmp");
        let err2 = write_temp_file_synced(&missing_parent_tmp, b"data").unwrap_err();
        assert!(err2.contains("Write failed"), "unexpected error: {}", err2);
        assert!(!missing_parent_tmp.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_with_backup_swaps_and_cleans_backup_on_success() {
        let dir = unique_test_dir("bak_ok");
        let target = dir.join("show.json");
        let tmp = dir.join(".show.json.tmp");
        let backup = dir.join(".show.json.bak");
        fs::write(&target, "old").unwrap();
        fs::write(&tmp, "new").unwrap();

        replace_with_backup(&tmp, &target, &backup, |from, to| fs::rename(from, to))
            .expect("swap should succeed");
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert!(!tmp.exists());
        assert!(!backup.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_with_backup_cleans_tmp_when_backup_rename_fails() {
        let dir = unique_test_dir("bak_fail");
        let target = dir.join("show.json");
        let tmp = dir.join(".show.json.tmp");
        let backup = dir.join(".show.json.bak");
        fs::write(&target, "original").unwrap();
        fs::write(&tmp, "new").unwrap();

        let err = replace_with_backup(&tmp, &target, &backup, |_from, _to| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "file locked",
            ))
        })
        .unwrap_err();

        assert!(err.contains("Atomic backup failed"));
        assert_eq!(fs::read_to_string(&target).unwrap(), "original");
        assert!(!tmp.exists());
        assert!(!backup.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_with_backup_restores_original_when_replacement_fails() {
        let dir = unique_test_dir("bak_restore");
        let target = dir.join("show.json");
        let tmp = dir.join(".show.json.tmp");
        let backup = dir.join(".show.json.bak");
        fs::write(&target, "original").unwrap();
        fs::write(&tmp, "new").unwrap();

        let mut call = 0usize;
        let err = replace_with_backup(&tmp, &target, &backup, |from, to| {
            call += 1;
            if call == 2 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "simulated replace failure",
                ));
            }
            fs::rename(from, to)
        })
        .unwrap_err();

        assert!(err.contains("original file restored"), "unexpected: {}", err);
        assert_eq!(fs::read_to_string(&target).unwrap(), "original");
        assert!(!tmp.exists());
        assert!(!backup.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_with_backup_reports_backup_path_when_restore_fails() {
        let dir = unique_test_dir("bak_restore_fail");
        let target = dir.join("show.json");
        let tmp = dir.join(".show.json.tmp");
        let backup = dir.join(".show.json.bak");
        fs::write(&target, "original").unwrap();
        fs::write(&tmp, "new").unwrap();

        let mut call = 0usize;
        let err = replace_with_backup(&tmp, &target, &backup, |from, to| {
            call += 1;
            if call == 1 {
                return fs::rename(from, to);
            }
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "simulated locked target",
            ))
        })
        .unwrap_err();

        let backup_str = backup.display().to_string();
        assert!(
            err.contains(&backup_str),
            "error must report backup path '{}', got: {}",
            backup_str,
            err
        );
        assert!(!tmp.exists());
        assert!(backup.exists());
        assert_eq!(fs::read_to_string(&backup).unwrap(), "original");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn allowed_updater_url_enforces_https_and_github_hosts() {
        assert!(is_allowed_https_updater_url(
            "https://github.com/hamzakarkich-com/VJexa/releases/latest/download/latest.json"
        ));
        assert!(is_allowed_https_updater_url(
            "https://raw.githubusercontent.com/hamzakarkich-com/VJexa/main/remote-config/vjexa-config.json"
        ));
        assert!(!is_allowed_https_updater_url("http://github.com/foo/bar"));
        assert!(!is_allowed_https_updater_url("https://evil.example.com/latest.json"));
        assert!(!is_allowed_https_updater_url("https://user:pass@github.com/foo/bar"));
        assert!(!is_allowed_https_updater_url("https://evil.com\\@github.com/foo"));
    }

    #[test]
    fn normalize_cli_media_arg_prefixes_leading_dash_relative_paths() {
        assert_eq!(normalize_cli_media_arg("-clip.mp4"), "./-clip.mp4");
        assert_eq!(normalize_cli_media_arg("clip.mp4"), "clip.mp4");
        assert_eq!(normalize_cli_media_arg("/tmp/-clip.mp4"), "/tmp/-clip.mp4");
    }
}
