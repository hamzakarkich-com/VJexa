//! Dedicated-thread native FFmpeg video decoder with D3D11VA/software fallback.
//!
//! Uses host `ffmpeg` / `ffprobe` subprocess pipes so real video decoding works
//! without unverified C bindings or breaking `Cargo.lock`, with strict process
//! lifecycle cleanup, bounded frame queues, seek epoch invalidation, looping,
//! pause/resume, and automatic D3D11VA -> software fallback.

use super::queue::{AvSyncClock, DecodedFrame, DecodedFrameQueue, PixelFormat, QueueMetrics};
use super::runtime::discover_runtime_tools_with_dir;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Active decoder acceleration mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum DecoderBackendKind {
    D3d11vaHardware,
    SoftwareFallback,
    Unavailable,
}

/// Lifecycle states of a native decoder worker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum DecoderState {
    Idle,
    Opening,
    Playing,
    Paused,
    Stopped,
    EndOfStream,
    Error,
}

/// Structured native decoder errors surfaced without panicking the UI thread.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum DecoderError {
    FileNotFound(String),
    UnsupportedCodec(String),
    CorruptedMedia(String),
    HardwareInitFailed(String),
    DeviceLost(String),
    BackendUnavailable(String),
    QueueClosed,
    IoError(String),
}

impl std::fmt::Display for DecoderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::FileNotFound(p) => write!(f, "Media file not found: {}", p),
            Self::UnsupportedCodec(c) => write!(f, "Unsupported codec: {}", c),
            Self::CorruptedMedia(m) => write!(f, "Corrupted media stream: {}", m),
            Self::HardwareInitFailed(m) => write!(f, "Hardware decoder init failed: {}", m),
            Self::DeviceLost(m) => write!(f, "GPU device lost: {}", m),
            Self::BackendUnavailable(m) => write!(f, "Native decoder unavailable: {}", m),
            Self::QueueClosed => write!(f, "Decoder command queue closed"),
            Self::IoError(m) => write!(f, "Decoder I/O error: {}", m),
        }
    }
}

impl std::error::Error for DecoderError {}

/// Commands sent from the host manager to a dedicated decoder thread.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DecoderCommand {
    Open {
        path: String,
        prefer_hw: bool,
        #[serde(default)]
        autoplay: bool,
        #[serde(default)]
        loop_enabled: bool,
    },
    Play,
    Pause,
    Seek {
        position_ms: u64,
    },
    SetLoop {
        enabled: bool,
    },
    SetSpeed {
        speed: f64,
    },
    Stop,
    Shutdown,
}

/// Parsed metadata for the primary video stream returned by `ffprobe`.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ProbedVideoStream {
    pub codec: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_ms: u64,
}

/// Thread-safe snapshot of a decoder worker's current state and metrics.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DecoderStatus {
    pub state: DecoderState,
    pub backend: DecoderBackendKind,
    pub path: Option<String>,
    pub codec: Option<String>,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_ms: u64,
    pub position_ms: u64,
    pub loop_enabled: bool,
    pub speed: f64,
    pub seek_epoch: u64,
    pub decoded_frames: u64,
    pub fallback_reason: Option<String>,
    pub last_error: Option<String>,
    pub queue: QueueMetrics,
}

impl Default for DecoderStatus {
    fn default() -> Self {
        Self {
            state: DecoderState::Idle,
            backend: DecoderBackendKind::Unavailable,
            path: None,
            codec: None,
            width: 0,
            height: 0,
            fps: 0.0,
            duration_ms: 0,
            position_ms: 0,
            loop_enabled: false,
            speed: 1.0,
            seek_epoch: 0,
            decoded_frames: 0,
            fallback_reason: None,
            last_error: None,
            queue: QueueMetrics::default(),
        }
    }
}

/// Selects the initial decoder backend and computes automatic fallback policy.
pub fn select_decoder_backend(
    prefer_hw: bool,
    d3d11va_supported: bool,
    hw_failure_reason: Option<&str>,
) -> (DecoderBackendKind, Option<String>) {
    if prefer_hw && d3d11va_supported && hw_failure_reason.is_none() {
        return (DecoderBackendKind::D3d11vaHardware, None);
    }
    if let Some(reason) = hw_failure_reason {
        return (
            DecoderBackendKind::SoftwareFallback,
            Some(format!("Fell back to software decode: {}", reason)),
        );
    }
    if prefer_hw && !d3d11va_supported {
        return (
            DecoderBackendKind::SoftwareFallback,
            Some("D3D11VA unavailable on host — software decode selected".to_string()),
        );
    }
    (DecoderBackendKind::SoftwareFallback, None)
}

/// Result of inspecting the host `ffmpeg` binary for hardware acceleration support.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct FfmpegHwProbe {
    pub ffmpeg_found: bool,
    pub d3d11va_listed: bool,
    pub hwaccels: Vec<String>,
}

/// Parses the output lines of `ffmpeg -hide_banner -hwaccels`.
pub fn parse_ffmpeg_hwaccels(output: &str) -> Vec<String> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty() && !line.eq_ignore_ascii_case("Hardware acceleration methods:")
        })
        .map(str::to_ascii_lowercase)
        .collect()
}

fn hidden_cmd(program: &str) -> Command {
    #[cfg(windows)]
    {
        let mut cmd = Command::new(program);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(not(windows))]
    {
        Command::new(program)
    }
}

fn safe_media_arg(file_path: &str) -> String {
    let path = Path::new(file_path);
    if path.is_relative() && file_path.starts_with('-') {
        format!("./{}", file_path)
    } else {
        file_path.to_string()
    }
}

/// Probes host, bundled, or app-managed `ffmpeg` without blocking the UI thread.
pub fn probe_ffmpeg_hwaccels_with_dir(app_managed_dir: Option<&Path>) -> FfmpegHwProbe {
    let tools = discover_runtime_tools_with_dir(app_managed_dir);
    let program = tools.ffmpeg.program_or_default("ffmpeg");
    match hidden_cmd(program)
        .args(["-hide_banner", "-hwaccels"])
        .output()
    {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let hwaccels = parse_ffmpeg_hwaccels(&stdout);
            let d3d11va_listed = hwaccels.iter().any(|a| a == "d3d11va");
            FfmpegHwProbe {
                ffmpeg_found: true,
                d3d11va_listed,
                hwaccels,
            }
        }
        _ => FfmpegHwProbe::default(),
    }
}

/// Probes host or bundled `ffmpeg` without blocking the UI thread or flashing a console window.
pub fn probe_ffmpeg_hwaccels() -> FfmpegHwProbe {
    probe_ffmpeg_hwaccels_with_dir(None)
}

/// Parses a rational frame rate string (e.g. `"30000/1001"` or `"60"`) safely.
pub fn parse_rational_fps(raw: &str) -> f64 {
    let trimmed = raw.trim();
    if let Some((num_s, den_s)) = trimmed.split_once('/') {
        let num = num_s.trim().parse::<f64>().unwrap_or(0.0);
        let den = den_s.trim().parse::<f64>().unwrap_or(0.0);
        if num.is_finite() && den.is_finite() && num > 0.0 && den > 0.0 {
            return (num / den).clamp(1.0, 240.0);
        }
        return 30.0;
    }
    let val = trimmed.parse::<f64>().unwrap_or(30.0);
    if val.is_finite() && val > 0.0 {
        val.clamp(1.0, 240.0)
    } else {
        30.0
    }
}

/// Parses `ffprobe -of json` output for the first video stream.
pub fn parse_ffprobe_video_json(raw_json: &str) -> Result<ProbedVideoStream, DecoderError> {
    let parsed: serde_json::Value = serde_json::from_str(raw_json)
        .map_err(|e| DecoderError::CorruptedMedia(format!("invalid probe JSON: {}", e)))?;

    let stream = parsed
        .get("streams")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .ok_or_else(|| DecoderError::UnsupportedCodec("no video stream found".to_string()))?;

    let codec = stream
        .get("codec_name")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_ascii_lowercase();
    let width = stream.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let height = stream.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    if width == 0 || height == 0 {
        return Err(DecoderError::CorruptedMedia(
            "video stream has zero dimensions".to_string(),
        ));
    }

    let fps_str = stream
        .get("r_frame_rate")
        .or_else(|| stream.get("avg_frame_rate"))
        .and_then(|v| v.as_str())
        .unwrap_or("30/1");
    let fps = parse_rational_fps(fps_str);

    let duration_sec = parsed
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0);

    Ok(ProbedVideoStream {
        codec,
        width,
        height,
        fps,
        duration_ms: (duration_sec * 1000.0).round() as u64,
    })
}

/// Inspects a local media file with `ffprobe` (checking optional app-managed dir first).
pub fn probe_video_stream_with_dir(
    file_path: &str,
    app_managed_dir: Option<&Path>,
) -> Result<ProbedVideoStream, DecoderError> {
    let validated = validate_media_path(file_path)?;
    let safe_arg = safe_media_arg(&validated);
    let tools = discover_runtime_tools_with_dir(app_managed_dir);
    let program = tools.ffprobe.program_or_default("ffprobe");
    let output = hidden_cmd(program)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name,width,height,r_frame_rate,avg_frame_rate:format=duration",
            "-of",
            "json",
            &safe_arg,
        ])
        .output()
        .map_err(|e| DecoderError::BackendUnavailable(format!("ffprobe unavailable: {}", e)))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(DecoderError::CorruptedMedia(
            stderr.trim().to_string(),
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_ffprobe_video_json(&stdout)
}

/// Inspects a local media file with `ffprobe` to obtain codec, dimensions, fps, and duration.
pub fn probe_video_stream(file_path: &str) -> Result<ProbedVideoStream, DecoderError> {
    probe_video_stream_with_dir(file_path, None)
}

/// Maps `PixelFormat` to FFmpeg `-pix_fmt` identifier.
pub fn ffmpeg_pix_fmt(format: PixelFormat) -> &'static str {
    match format {
        PixelFormat::Nv12 => "nv12",
        PixelFormat::Yuv420p => "yuv420p",
        PixelFormat::Bgra8 => "bgra",
        PixelFormat::Rgba8 => "rgba",
    }
}

/// Builds deterministic FFmpeg decode arguments for piping raw video frames.
pub fn build_ffmpeg_decode_args(
    file_path: &str,
    backend: DecoderBackendKind,
    format: PixelFormat,
    seek_ms: u64,
) -> Vec<String> {
    let mut args = vec![
        "-nostdin".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
    ];
    if backend == DecoderBackendKind::D3d11vaHardware {
        args.push("-hwaccel".to_string());
        args.push("d3d11va".to_string());
    }
    if seek_ms > 0 {
        let sec = (seek_ms as f64) / 1000.0;
        args.push("-ss".to_string());
        args.push(format!("{:.3}", sec));
    }
    args.push("-i".to_string());
    args.push(safe_media_arg(file_path));
    args.push("-an".to_string());
    args.push("-sn".to_string());
    args.push("-dn".to_string());
    args.push("-f".to_string());
    args.push("rawvideo".to_string());
    args.push("-pix_fmt".to_string());
    args.push(ffmpeg_pix_fmt(format).to_string());
    args.push("pipe:1".to_string());
    args
}

/// Validates a media path before passing it to any native decoder backend.
pub fn validate_media_path(raw: &str) -> Result<String, DecoderError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(DecoderError::FileNotFound("empty path".to_string()));
    }
    let path = Path::new(trimmed);
    if !path.is_file() {
        return Err(DecoderError::FileNotFound(trimmed.to_string()));
    }
    Ok(trimmed.to_string())
}

/// Preferred frame format for a decoder backend to minimize conversions.
pub fn preferred_frame_format(backend: DecoderBackendKind) -> PixelFormat {
    match backend {
        DecoderBackendKind::D3d11vaHardware => PixelFormat::Nv12,
        DecoderBackendKind::SoftwareFallback | DecoderBackendKind::Unavailable => {
            PixelFormat::Yuv420p
        }
    }
}

fn spawn_ffmpeg_pipe(
    path: &str,
    backend: DecoderBackendKind,
    format: PixelFormat,
    seek_ms: u64,
    app_managed_dir: Option<&Path>,
) -> Result<Child, DecoderError> {
    let args = build_ffmpeg_decode_args(path, backend, format, seek_ms);
    let tools = discover_runtime_tools_with_dir(app_managed_dir);
    let program = tools.ffmpeg.program_or_default("ffmpeg");
    hidden_cmd(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| DecoderError::BackendUnavailable(format!("ffmpeg spawn failed: {}", e)))
}

fn terminate_child(child: &mut Option<Child>) {
    if let Some(mut proc) = child.take() {
        let _ = proc.kill();
        let _ = proc.wait();
    }
}

struct ActiveSession {
    path: String,
    stream: ProbedVideoStream,
    backend: DecoderBackendKind,
    format: PixelFormat,
    frame_bytes: usize,
    frame_duration_ms: u64,
    next_pts_ms: u64,
    frames_from_child: u64,
    child: Option<Child>,
    d3d11va_allowed: bool,
    tried_sw_fallback: bool,
    app_managed_dir: Option<PathBuf>,
}

impl ActiveSession {
    fn restart_pipe(&mut self, seek_ms: u64) -> Result<(), DecoderError> {
        terminate_child(&mut self.child);
        self.next_pts_ms = seek_ms;
        self.frames_from_child = 0;
        let child = spawn_ffmpeg_pipe(
            &self.path,
            self.backend,
            self.format,
            seek_ms,
            self.app_managed_dir.as_deref(),
        )?;
        self.child = Some(child);
        Ok(())
    }

    fn shutdown(&mut self) {
        terminate_child(&mut self.child);
    }
}

impl Drop for ActiveSession {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Dedicated background worker thread managing bounded command & frame queues.
pub struct DecoderWorker {
    tx: SyncSender<DecoderCommand>,
    frames: Arc<DecodedFrameQueue>,
    status: Arc<Mutex<DecoderStatus>>,
    join: Option<JoinHandle<()>>,
}

impl DecoderWorker {
    pub fn spawn(max_frames: usize, max_bytes: usize, command_bound: usize) -> Self {
        Self::spawn_with_app_dir(max_frames, max_bytes, command_bound, None)
    }

    pub fn spawn_with_app_dir(
        max_frames: usize,
        max_bytes: usize,
        command_bound: usize,
        app_managed_dir: Option<PathBuf>,
    ) -> Self {
        let (tx, rx) = mpsc::sync_channel::<DecoderCommand>(command_bound.max(4));
        let frames = Arc::new(DecodedFrameQueue::new(max_frames, max_bytes));
        let status = Arc::new(Mutex::new(DecoderStatus::default()));

        let frames_worker = Arc::clone(&frames);
        let status_worker = Arc::clone(&status);
        let join = thread::Builder::new()
            .name("vjexa-native-decoder".to_string())
            .spawn(move || Self::worker_loop(rx, frames_worker, status_worker, app_managed_dir))
            .ok();

        Self {
            tx,
            frames,
            status,
            join,
        }
    }

    fn apply_command(
        cmd: DecoderCommand,
        session: &mut Option<ActiveSession>,
        clock: &mut AvSyncClock,
        frames: &Arc<DecodedFrameQueue>,
        status: &Arc<Mutex<DecoderStatus>>,
        hw_probe: &mut FfmpegHwProbe,
        app_managed_dir: Option<&Path>,
    ) -> bool {
        match cmd {
            DecoderCommand::Open {
                path,
                prefer_hw,
                autoplay,
                loop_enabled,
            } => {
                if let Some(mut old) = session.take() {
                    old.shutdown();
                }
                frames.clear();
                // Re-probe if FFmpeg wasn't found previously (e.g. user installed it on demand).
                if !hw_probe.ffmpeg_found {
                    *hw_probe = probe_ffmpeg_hwaccels_with_dir(app_managed_dir);
                }
                *session = Self::open_session(
                    &path,
                    prefer_hw,
                    autoplay,
                    loop_enabled,
                    clock,
                    status,
                    hw_probe,
                    app_managed_dir,
                );
            }
            DecoderCommand::Play => {
                if let Some(active) = session.as_mut() {
                    if active.child.is_none() {
                        let start_ms = clock.position_ms();
                        if active.restart_pipe(start_ms).is_err() {
                            if let Ok(mut s) = status.lock() {
                                s.state = DecoderState::Error;
                                s.last_error =
                                    Some("Failed to restart FFmpeg decode process".to_string());
                            }
                            return true;
                        }
                    }
                    clock.set_playing(true);
                    if let Ok(mut s) = status.lock() {
                        if matches!(
                            s.state,
                            DecoderState::Paused | DecoderState::Stopped | DecoderState::EndOfStream
                        ) {
                            s.state = DecoderState::Playing;
                        }
                    }
                }
            }
            DecoderCommand::Pause => {
                clock.set_playing(false);
                if let Ok(mut s) = status.lock() {
                    if s.state == DecoderState::Playing {
                        s.state = DecoderState::Paused;
                    }
                }
            }
            DecoderCommand::Seek { position_ms } => {
                let clamped = if let Some(active) = session.as_ref() {
                    if active.stream.duration_ms > 0 {
                        position_ms.min(active.stream.duration_ms)
                    } else {
                        position_ms
                    }
                } else {
                    position_ms
                };
                let epoch = clock.seek_to(clamped);
                frames.retain_epoch(epoch);
                if let Some(active) = session.as_mut() {
                    if let Err(err) = active.restart_pipe(clamped) {
                        if let Ok(mut s) = status.lock() {
                            s.state = DecoderState::Error;
                            s.last_error = Some(err.to_string());
                        }
                    } else if let Ok(mut s) = status.lock() {
                        s.position_ms = clamped;
                        s.seek_epoch = epoch;
                        if s.state == DecoderState::EndOfStream {
                            s.state = if clock.is_playing() {
                                DecoderState::Playing
                            } else {
                                DecoderState::Paused
                            };
                        }
                    }
                } else if let Ok(mut s) = status.lock() {
                    s.position_ms = clamped;
                    s.seek_epoch = epoch;
                }
            }
            DecoderCommand::SetLoop { enabled } => {
                if let Ok(mut s) = status.lock() {
                    s.loop_enabled = enabled;
                }
            }
            DecoderCommand::SetSpeed { speed } => {
                clock.set_speed(speed);
                if let Ok(mut s) = status.lock() {
                    if speed.is_finite() {
                        s.speed = speed.clamp(0.25, 4.0);
                    }
                }
            }
            DecoderCommand::Stop => {
                clock.set_playing(false);
                let epoch = clock.seek_to(0);
                if let Some(active) = session.as_mut() {
                    active.shutdown();
                    active.next_pts_ms = 0;
                    active.frames_from_child = 0;
                }
                frames.clear();
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Stopped;
                    s.position_ms = 0;
                    s.seek_epoch = epoch;
                }
            }
            DecoderCommand::Shutdown => {
                if let Some(mut active) = session.take() {
                    active.shutdown();
                }
                frames.close();
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Stopped;
                }
                return false;
            }
        }
        true
    }

    fn worker_loop(
        rx: Receiver<DecoderCommand>,
        frames: Arc<DecodedFrameQueue>,
        status: Arc<Mutex<DecoderStatus>>,
        app_managed_dir: Option<PathBuf>,
    ) {
        let mut hw_probe = probe_ffmpeg_hwaccels_with_dir(app_managed_dir.as_deref());
        let mut session: Option<ActiveSession> = None;
        let mut clock = AvSyncClock::default();
        let mut last_tick = Instant::now();

        loop {
            let drain_timeout = if clock.is_playing() && session.is_some() {
                Duration::from_millis(1)
            } else {
                Duration::from_millis(25)
            };

            match rx.recv_timeout(drain_timeout) {
                Ok(cmd) => {
                    let keep_running = Self::apply_command(
                        cmd,
                        &mut session,
                        &mut clock,
                        &frames,
                        &status,
                        &mut hw_probe,
                        app_managed_dir.as_deref(),
                    );
                    if !keep_running {
                        break;
                    }
                    last_tick = Instant::now();
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }

            // Drain any extra queued commands promptly before blocking on frame read.
            while let Ok(cmd) = rx.try_recv() {
                let keep_running = Self::apply_command(
                    cmd,
                    &mut session,
                    &mut clock,
                    &frames,
                    &status,
                    &mut hw_probe,
                    app_managed_dir.as_deref(),
                );
                if !keep_running {
                    if let Some(mut active) = session.take() {
                        active.shutdown();
                    }
                    frames.close();
                    return;
                }
            }

            let now = Instant::now();
            let elapsed_ms = now.duration_since(last_tick).as_secs_f64() * 1000.0;
            last_tick = now;

            let loop_enabled = status.lock().map(|s| s.loop_enabled).unwrap_or(false);
            let loop_dur = session
                .as_ref()
                .filter(|_| loop_enabled)
                .map(|a| a.stream.duration_ms);
            clock.advance(elapsed_ms, loop_dur);

            if !clock.is_playing() {
                continue;
            }

            let Some(active) = session.as_mut() else {
                continue;
            };
            let Some(child) = active.child.as_mut() else {
                continue;
            };
            let Some(stdout) = child.stdout.as_mut() else {
                continue;
            };

            let mut buf = vec![0u8; active.frame_bytes];
            match read_full_frame(stdout, &mut buf) {
                Ok(true) => {
                    let pts_ms = active.next_pts_ms;
                    active.next_pts_ms = pts_ms.saturating_add(active.frame_duration_ms);
                    active.frames_from_child = active.frames_from_child.saturating_add(1);
                    let frame = DecodedFrame::cpu_frame(
                        pts_ms,
                        active.frame_duration_ms,
                        active.stream.width,
                        active.stream.height,
                        active.format,
                        clock.seek_epoch(),
                        buf,
                    );
                    frames.push(frame);
                    if let Ok(mut s) = status.lock() {
                        s.position_ms = pts_ms;
                        s.decoded_frames = s.decoded_frames.saturating_add(1);
                        s.state = DecoderState::Playing;
                    }
                }
                Ok(false) => {
                    // Clean EOF (or failed HW init before first frame).
                    let failed_hw_early = active.backend == DecoderBackendKind::D3d11vaHardware
                        && active.d3d11va_allowed
                        && !active.tried_sw_fallback
                        && active.frames_from_child == 0;
                    terminate_child(&mut active.child);

                    if failed_hw_early {
                        active.tried_sw_fallback = true;
                        active.backend = DecoderBackendKind::SoftwareFallback;
                        active.format = preferred_frame_format(active.backend);
                        active.frame_bytes = active
                            .format
                            .expected_byte_len(active.stream.width, active.stream.height)
                            .unwrap_or(active.frame_bytes);
                        let resume_ms = active.next_pts_ms;
                        match active.restart_pipe(resume_ms) {
                            Ok(()) => {
                                if let Ok(mut s) = status.lock() {
                                    s.backend = active.backend;
                                    s.fallback_reason = Some(
                                        "D3D11VA failed before first frame; using software decode."
                                            .to_string(),
                                    );
                                }
                            }
                            Err(err) => {
                                clock.set_playing(false);
                                if let Ok(mut s) = status.lock() {
                                    s.state = DecoderState::Error;
                                    s.last_error = Some(err.to_string());
                                }
                            }
                        }
                    } else if loop_enabled {
                        let epoch = clock.seek_to(0);
                        if active.restart_pipe(0).is_ok() {
                            if let Ok(mut s) = status.lock() {
                                s.position_ms = 0;
                                s.seek_epoch = epoch;
                                s.state = DecoderState::Playing;
                            }
                        } else {
                            clock.set_playing(false);
                            if let Ok(mut s) = status.lock() {
                                s.state = DecoderState::Error;
                                s.last_error = Some("Failed to loop video stream".to_string());
                            }
                        }
                    } else {
                        clock.set_playing(false);
                        if let Ok(mut s) = status.lock() {
                            s.state = DecoderState::EndOfStream;
                        }
                    }
                }
                Err(err) => {
                    terminate_child(&mut active.child);
                    clock.set_playing(false);
                    if let Ok(mut s) = status.lock() {
                        s.state = DecoderState::Error;
                        s.last_error = Some(err.to_string());
                    }
                }
            }
        }

        if let Some(mut active) = session.take() {
            active.shutdown();
        }
        frames.close();
    }

    fn open_session(
        raw_path: &str,
        prefer_hw: bool,
        autoplay: bool,
        loop_enabled: bool,
        clock: &mut AvSyncClock,
        status: &Arc<Mutex<DecoderStatus>>,
        hw_probe: &FfmpegHwProbe,
        app_managed_dir: Option<&Path>,
    ) -> Option<ActiveSession> {
        if let Ok(mut s) = status.lock() {
            s.state = DecoderState::Opening;
            s.last_error = None;
            s.fallback_reason = None;
            s.decoded_frames = 0;
            s.loop_enabled = loop_enabled;
        }

        let validated = match validate_media_path(raw_path) {
            Ok(p) => p,
            Err(err) => {
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Error;
                    s.backend = DecoderBackendKind::Unavailable;
                    s.last_error = Some(err.to_string());
                }
                return None;
            }
        };

        if !hw_probe.ffmpeg_found {
            let err = DecoderError::BackendUnavailable(
                "FFmpeg runtime was not found (bundled, auto-installed, or on PATH).".to_string(),
            );
            if let Ok(mut s) = status.lock() {
                s.state = DecoderState::Error;
                s.backend = DecoderBackendKind::Unavailable;
                s.path = Some(validated);
                s.fallback_reason = Some(
                    "Install the FFmpeg runtime from Settings -> Media Engine or use WebView2 output."
                        .to_string(),
                );
                s.last_error = Some(err.to_string());
            }
            return None;
        }

        let stream = match probe_video_stream_with_dir(&validated, app_managed_dir) {
            Ok(info) => info,
            Err(err) => {
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Error;
                    s.backend = DecoderBackendKind::Unavailable;
                    s.path = Some(validated);
                    s.last_error = Some(err.to_string());
                }
                return None;
            }
        };

        let (mut backend, mut fallback) =
            select_decoder_backend(prefer_hw, hw_probe.d3d11va_listed, None);
        let mut format = preferred_frame_format(backend);
        let Some(mut frame_bytes) = format.expected_byte_len(stream.width, stream.height) else {
            if let Ok(mut s) = status.lock() {
                s.state = DecoderState::Error;
                s.last_error = Some("Video frame dimensions overflow byte budget".to_string());
            }
            return None;
        };

        let child = match spawn_ffmpeg_pipe(&validated, backend, format, 0, app_managed_dir) {
            Ok(c) => c,
            Err(err) if backend == DecoderBackendKind::D3d11vaHardware => {
                backend = DecoderBackendKind::SoftwareFallback;
                format = preferred_frame_format(backend);
                frame_bytes = format
                    .expected_byte_len(stream.width, stream.height)
                    .unwrap_or(frame_bytes);
                fallback = Some(format!("D3D11VA spawn failed: {}; using software decode", err));
                match spawn_ffmpeg_pipe(&validated, backend, format, 0, app_managed_dir) {
                    Ok(c) => c,
                    Err(sw_err) => {
                        if let Ok(mut s) = status.lock() {
                            s.state = DecoderState::Error;
                            s.backend = DecoderBackendKind::Unavailable;
                            s.last_error = Some(sw_err.to_string());
                        }
                        return None;
                    }
                }
            }
            Err(err) => {
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Error;
                    s.backend = DecoderBackendKind::Unavailable;
                    s.last_error = Some(err.to_string());
                }
                return None;
            }
        };

        let frame_duration_ms = (1000.0 / stream.fps.max(1.0)).round().max(1.0) as u64;
        let epoch = clock.seek_to(0);
        clock.set_playing(autoplay);

        if let Ok(mut s) = status.lock() {
            s.state = if autoplay {
                DecoderState::Playing
            } else {
                DecoderState::Paused
            };
            s.backend = backend;
            s.path = Some(validated.clone());
            s.codec = Some(stream.codec.clone());
            s.width = stream.width;
            s.height = stream.height;
            s.fps = stream.fps;
            s.duration_ms = stream.duration_ms;
            s.position_ms = 0;
            s.seek_epoch = epoch;
            s.fallback_reason = fallback;
            s.last_error = None;
        }

        if !autoplay {
            terminate_child(&mut Some(child));
            return Some(ActiveSession {
                path: validated,
                stream,
                backend,
                format,
                frame_bytes,
                frame_duration_ms,
                next_pts_ms: 0,
                frames_from_child: 0,
                child: None,
                d3d11va_allowed: hw_probe.d3d11va_listed,
                tried_sw_fallback: backend == DecoderBackendKind::SoftwareFallback,
                app_managed_dir: app_managed_dir.map(Path::to_path_buf),
            });
        }

        Some(ActiveSession {
            path: validated,
            stream,
            backend,
            format,
            frame_bytes,
            frame_duration_ms,
            next_pts_ms: 0,
            frames_from_child: 0,
            child: Some(child),
            d3d11va_allowed: hw_probe.d3d11va_listed,
            tried_sw_fallback: backend == DecoderBackendKind::SoftwareFallback,
            app_managed_dir: app_managed_dir.map(Path::to_path_buf),
        })
    }

    pub fn send(&self, cmd: DecoderCommand) -> Result<(), DecoderError> {
        self.tx.try_send(cmd).map_err(|_| DecoderError::QueueClosed)
    }

    pub fn pop_frame(&self) -> Option<DecodedFrame> {
        self.frames.try_pop()
    }

    /// Returns a shared handle to the bounded decoded-frame queue for the D3D11 renderer thread.
    pub fn frame_queue(&self) -> Arc<DecodedFrameQueue> {
        Arc::clone(&self.frames)
    }

    pub fn status(&self) -> DecoderStatus {
        let mut snap = self.status.lock().map(|s| s.clone()).unwrap_or_default();
        snap.queue = self.frames.metrics();
        snap
    }

    pub fn shutdown(&mut self) {
        let _ = self.tx.send(DecoderCommand::Shutdown);
        self.frames.close();
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for DecoderWorker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn read_full_frame<R: Read>(reader: &mut R, buf: &mut [u8]) -> Result<bool, DecoderError> {
    let mut filled = 0usize;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) => return Ok(false),
            Ok(n) => filled += n,
            Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(DecoderError::IoError(e.to_string())),
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ffmpeg_hwaccels_extracts_methods() {
        let sample = "Hardware acceleration methods:\ncuda\ndxva2\nd3d11va\n\n";
        let list = parse_ffmpeg_hwaccels(sample);
        assert_eq!(list, vec!["cuda", "dxva2", "d3d11va"]);
    }

    #[test]
    fn parse_ffprobe_video_json_handles_h264_hevc_and_errors() {
        let ok_json = r#"{
            "streams": [{
                "codec_name": "h264",
                "width": 1920,
                "height": 1080,
                "r_frame_rate": "30000/1001"
            }],
            "format": { "duration": "12.500" }
        }"#;
        let info = parse_ffprobe_video_json(ok_json).expect("valid json should parse");
        assert_eq!(info.codec, "h264");
        assert_eq!(info.width, 1920);
        assert_eq!(info.height, 1080);
        assert!((info.fps - 29.97).abs() < 0.05);
        assert_eq!(info.duration_ms, 12_500);

        let hevc_json = r#"{
            "streams": [{
                "codec_name": "hevc",
                "width": 3840,
                "height": 2160,
                "r_frame_rate": "60/1"
            }],
            "format": { "duration": "5.0" }
        }"#;
        let hevc = parse_ffprobe_video_json(hevc_json).expect("hevc should parse");
        assert_eq!(hevc.codec, "hevc");
        assert_eq!(hevc.duration_ms, 5000);

        assert!(parse_ffprobe_video_json("{}").is_err());
        assert!(parse_ffprobe_video_json("not json").is_err());
        assert!(parse_ffprobe_video_json(
            r#"{"streams":[{"codec_name":"h264","width":0,"height":0}]}"#
        )
        .is_err());
    }

    #[test]
    fn build_ffmpeg_decode_args_supports_hw_sw_seek_and_safe_paths() {
        let hw_args = build_ffmpeg_decode_args(
            "-clip.mp4",
            DecoderBackendKind::D3d11vaHardware,
            PixelFormat::Nv12,
            2500,
        );
        assert!(hw_args.contains(&"-hwaccel".to_string()));
        assert!(hw_args.contains(&"d3d11va".to_string()));
        assert!(hw_args.contains(&"nv12".to_string()));
        assert!(hw_args.contains(&"2.500".to_string()));
        assert!(hw_args.contains(&"./-clip.mp4".to_string()));

        let sw_args = build_ffmpeg_decode_args(
            "clip.webm",
            DecoderBackendKind::SoftwareFallback,
            PixelFormat::Yuv420p,
            0,
        );
        assert!(!sw_args.contains(&"-hwaccel".to_string()));
        assert!(!sw_args.contains(&"-ss".to_string()));
        assert!(sw_args.contains(&"yuv420p".to_string()));
    }

    #[test]
    fn backend_selection_falls_back_gracefully() {
        let (hw, note) = select_decoder_backend(true, true, None);
        assert_eq!(hw, DecoderBackendKind::D3d11vaHardware);
        assert!(note.is_none());

        let (sw, note2) = select_decoder_backend(true, false, None);
        assert_eq!(sw, DecoderBackendKind::SoftwareFallback);
        assert!(note2.is_some());

        let (sw_err, note3) = select_decoder_backend(true, true, Some("device init error"));
        assert_eq!(sw_err, DecoderBackendKind::SoftwareFallback);
        assert!(note3.unwrap().contains("device init error"));
    }

    #[test]
    fn worker_handles_missing_file_seek_and_clean_shutdown() {
        let mut worker = DecoderWorker::spawn(4, 1024 * 1024, 8);
        worker
            .send(DecoderCommand::Open {
                path: "/nonexistent/vjexa_clip.mp4".to_string(),
                prefer_hw: true,
                autoplay: false,
                loop_enabled: false,
            })
            .expect("send open failed");
        thread::sleep(Duration::from_millis(80));

        let status = worker.status();
        assert_eq!(status.state, DecoderState::Error);
        assert_eq!(status.backend, DecoderBackendKind::Unavailable);
        assert!(status.last_error.unwrap().contains("not found"));

        worker
            .send(DecoderCommand::Seek { position_ms: 1500 })
            .expect("send seek failed");
        thread::sleep(Duration::from_millis(50));
        assert_eq!(worker.status().seek_epoch, 1);
        assert_eq!(worker.status().position_ms, 1500);

        worker.shutdown();
        assert!(worker.status().queue.closed);
    }

    #[test]
    fn preferred_format_matches_backend_zero_copy_path() {
        assert_eq!(
            preferred_frame_format(DecoderBackendKind::D3d11vaHardware),
            PixelFormat::Nv12
        );
        assert_eq!(
            preferred_frame_format(DecoderBackendKind::SoftwareFallback),
            PixelFormat::Yuv420p
        );
    }

    #[test]
    fn read_full_frame_handles_eof_cleanly() {
        let data = vec![7u8; 6];
        let mut cursor = io::Cursor::new(data);
        let mut buf = vec![0u8; 6];
        assert!(read_full_frame(&mut cursor, &mut buf).unwrap());
        assert_eq!(buf, vec![7u8; 6]);
        assert!(!read_full_frame(&mut cursor, &mut buf).unwrap());
    }
}
