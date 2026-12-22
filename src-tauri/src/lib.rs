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

const VIDEO_EXTS: &[&str] = &["mp4", "mov", "avi", "mkv", "webm", "wmv"];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp", "gif"];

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
    // Close existing output window if already open
    if let Some(existing) = app.get_webview_window("output") {
        let _ = existing.close();
    }

    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Could not read monitors: {}", e))?;

    let selected_idx = monitor_id
        .strip_prefix("monitor_")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);

    let target = monitors.get(selected_idx).or_else(|| monitors.first());

    let mut builder = WebviewWindowBuilder::new(
        &app,
        "output",
        WebviewUrl::App("index.html?window=output".into()),
    )
    .title("VJexa Output")
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false);

    if let Some(mon) = target {
        let pos = mon.position();
        let size = mon.size();
        builder = builder
            .position(pos.x as f64 / mon.scale_factor(), pos.y as f64 / mon.scale_factor())
            .inner_size(size.width as f64 / mon.scale_factor(), size.height as f64 / mon.scale_factor());

        let win = builder
            .build()
            .map_err(|e| format!("Failed to create output window: {}", e))?;

        let _ = win.set_position(PhysicalPosition::new(pos.x, pos.y));
        let _ = win.set_size(PhysicalSize::new(size.width, size.height));
        if fullscreen {
            let _ = win.set_fullscreen(true);
        }
    } else {
        let win = builder
            .inner_size(width as f64, height as f64)
            .build()
            .map_err(|e| format!("Failed to create output window: {}", e))?;
        if fullscreen {
            let _ = win.set_fullscreen(true);
        }
    }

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
    for entry in WalkDir::new(root).follow_links(false).into_iter().filter_map(|e| e.ok()) {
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

    Ok(entries)
}

#[tauri::command]
fn probe_media(file_path: String) -> Result<NativeProbeResult, String> {
    let output = Command::new("ffprobe")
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

#[tauri::command]
fn generate_thumbnail(file_path: String) -> Result<String, String> {
    let output = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-ss",
            "1",
            "-i",
            &file_path,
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

    let b64 = base64::engine::general_purpose::STANDARD.encode(&output.stdout);
    Ok(format!("data:image/jpeg;base64,{}", b64))
}

#[tauri::command]
fn check_files_exist(paths: Vec<String>) -> HashMap<String, bool> {
    paths
        .into_iter()
        .map(|p| {
            let exists = Path::new(&p).exists();
            (p, exists)
        })
        .collect()
}

#[tauri::command]
fn save_project_file(file_path: String, contents: String) -> Result<(), String> {
    let target = PathBuf::from(&file_path);
    let tmp = target.with_extension("json.tmp");
    fs::write(&tmp, contents.as_bytes()).map_err(|e| format!("Write failed: {}", e))?;
    fs::rename(&tmp, &target).map_err(|e| format!("Atomic rename failed: {}", e))?;
    Ok(())
}

#[tauri::command]
fn load_project_file(file_path: String) -> Result<String, String> {
    fs::read_to_string(&file_path).map_err(|e| format!("Could not read project: {}", e))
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
    fs::write(path, contents.as_bytes()).map_err(|e| e.to_string())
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
    {
        let mut guard = state.0.lock().map_err(|_| "State lock poisoned")?;
        *guard = snapshot.clone();
    }
    let _ = app.emit("vjexa-engine-snapshot", snapshot);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(PlaybackState::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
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
