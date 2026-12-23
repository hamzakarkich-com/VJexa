mod playback;

use base64::Engine as _;
use playback::{EngineSnapshot, PlaybackState};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
use walkdir::WalkDir;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const VIDEO_EXTS: &[&str] = &["mp4", "mov", "avi", "mkv", "webm", "wmv", "m4v"];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp", "gif"];
const SCENE_SYNC_EVENT: &str = "vjexa-scene-sync";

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
    let endpoint = updater
        .get("endpoints")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    if pubkey.is_empty() {
        return (
            false,
            endpoint,
            Some("Update signing public key is not configured for this build.".into()),
        );
    }
    if let Some(ref url) = endpoint {
        if !url.starts_with("https://") {
            return (
                false,
                Some(url.clone()),
                Some("Updater endpoint must use HTTPS.".into()),
            );
        }
    } else {
        return (
            false,
            None,
            Some("No HTTPS updater endpoint is configured.".into()),
        );
    }

    (true, endpoint, None)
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
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        // Prevent console window flicker over live VJ output on Windows
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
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
fn check_engine_capabilities() -> EngineCapabilitiesResult {
    let (ffmpeg_available, ffmpeg_version) = probe_tool_version("ffmpeg");
    let (ffprobe_available, ffprobe_version) = probe_tool_version("ffprobe");
    EngineCapabilitiesResult {
        ffmpeg_available,
        ffmpeg_version,
        ffprobe_available,
        ffprobe_version,
    }
}

#[tauri::command]
fn list_monitors(app: AppHandle) -> Result<Vec<MonitorInfo>, String> {
    let primary_name = app
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());

    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Failed to enumerate monitors: {}", e))?;

    let result = monitors
        .into_iter()
        .enumerate()
        .map(|(idx, m)| {
            let name = m
                .name()
                .cloned()
                .unwrap_or_else(|| format!("Display {}", idx + 1));
            let pos = m.position();
            let size = m.size();
            let is_primary = primary_name.as_deref() == Some(name.as_str());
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
fn open_output_window(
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
        let _ = existing.set_fullscreen(false);
        if let Some(mon) = target {
            let pos = mon.position();
            let size = mon.size();
            let _ = existing.set_position(PhysicalPosition::new(pos.x, pos.y));
            let _ = existing.set_size(PhysicalSize::new(size.width, size.height));
        } else {
            let _ = existing.set_size(PhysicalSize::new(width.max(320), height.max(180)));
        }
        if fullscreen {
            let _ = existing.set_fullscreen(true);
        }
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    // Use plain "index.html" (no "?window=output" query string, which breaks embedded
    // asset resolution on Windows Tauri v2 and causes a blank white WebView2 window).
    let mut builder = WebviewWindowBuilder::new(
        &app,
        "output",
        WebviewUrl::App("index.html".into()),
    )
    .initialization_script("window.__VJEXA_WINDOW__ = 'output';")
    .title("VJexa Output")
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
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
        if fullscreen {
            let _ = win.set_fullscreen(true);
        }
        let _ = win.show();
        let _ = win.set_focus();
        win
    } else {
        let win = builder
            .inner_size(width.max(320) as f64, height.max(180) as f64)
            .build()
            .map_err(|e| format!("Failed to create output window: {}", e))?;
        if fullscreen {
            let _ = win.set_fullscreen(true);
        }
        let _ = win.show();
        let _ = win.set_focus();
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

#[tauri::command]
fn scan_media_folder(folder_path: String) -> Result<Vec<NativeMediaEntry>, String> {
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
        }
    }

    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(entries)
}

#[tauri::command]
fn probe_media(file_path: String) -> Result<NativeProbeResult, String> {
    let path = Path::new(&file_path);
    if !path.is_file() {
        return Err("Media file does not exist.".into());
    }

    let output = hidden_command("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=codec_name,codec_type,width,height",
            "-of",
            "json",
            &file_path,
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
        .unwrap_or(0.0);

    Ok(NativeProbeResult {
        width,
        height,
        duration_sec,
        codec,
        has_audio,
    })
}

fn run_ffmpeg_thumbnail(file_path: &str, seek_sec: &str) -> Result<Vec<u8>, String> {
    let output = hidden_command("ffmpeg")
        .args([
            "-v",
            "error",
            "-ss",
            seek_sec,
            "-i",
            file_path,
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
fn generate_thumbnail(file_path: String) -> Result<String, String> {
    if !Path::new(&file_path).is_file() {
        return Err("Media file does not exist.".into());
    }

    // Try frame at 1s first, then fall back to frame 0s for short clips (< 1s)
    let bytes = run_ffmpeg_thumbnail(&file_path, "1")
        .or_else(|_| run_ffmpeg_thumbnail(&file_path, "0"))?;

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:image/jpeg;base64,{}", b64))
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

fn save_project_file_atomic(file_path: &str, contents: &str) -> Result<(), String> {
    let target = validate_json_path(file_path)?;
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create directory: {}", e))?;
        }
    }

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project.json");
    let tmp = target.with_file_name(format!(".{}.tmp", file_name));

    fs::write(&tmp, contents.as_bytes()).map_err(|e| format!("Write failed: {}", e))?;

    if let Err(_err) = fs::rename(&tmp, &target) {
        // Windows rename fallback when destination exists or is briefly locked
        #[cfg(windows)]
        {
            if target.exists() {
                let _ = fs::remove_file(&target);
            }
            if let Err(retry_err) = fs::rename(&tmp, &target) {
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

    Ok(())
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
    let tmp = path.with_file_name(".preferences.json.tmp");
    fs::write(&tmp, contents.as_bytes()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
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
    snapshot: EngineSnapshot,
) -> Result<(), String> {
    let sanitized = snapshot.sanitized();
    {
        let mut guard = state.0.lock().map_err(|_| "State lock poisoned")?;
        *guard = sanitized.clone();
    }
    let _ = app.emit(SCENE_SYNC_EVENT, sanitized);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(PlaybackState::new())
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

    #[test]
    fn save_project_file_atomic_creates_and_overwrites() {
        let dir = std::env::temp_dir().join(format!("vjexa_test_{}", std::process::id()));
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

        let _ = fs::remove_dir_all(&dir);
    }
}
