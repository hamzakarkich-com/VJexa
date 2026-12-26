//! Dedicated-thread native FFmpeg video decoder with D3D11VA/software fallback.
//!
//! Uses host `ffmpeg` / `ffprobe` subprocess pipes so real video decoding works
//! without unverified C bindings or breaking `Cargo.lock`, with strict process
//! lifecycle cleanup, bounded frame queues, seek epoch invalidation, looping,
//! pause/resume, and automatic D3D11VA -> software fallback.

use super::queue::{AvSyncClock, DecodedFrame, DecodedFrameQueue, PixelFormat, QueueMetrics};
use super::runtime::discover_runtime_tools_with_dir;
#[cfg(feature = "hap")]
use super::hap_decoder::{
    decode_hap_frame_into, is_hap_file_candidate, HapDemuxReader, HapVariant,
};
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_STDERR_TAIL_BYTES: usize = 4096;

/// Active decoder acceleration mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum DecoderBackendKind {
    D3d11vaHardware,
    NativeHapGpu,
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
        #[serde(default)]
        start_ms: u64,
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
    #[serde(default)]
    pub color_space: Option<String>,
    #[serde(default)]
    pub color_range: Option<String>,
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
    pub decoder_fps: f64,
    pub active_pixel_format: Option<PixelFormat>,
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
            decoder_fps: 0.0,
            active_pixel_format: None,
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
    let width = stream
        .get("width")
        .and_then(|v| v.as_u64())
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(0);
    let height = stream
        .get("height")
        .and_then(|v| v.as_u64())
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(0);
    if width == 0 || height == 0 {
        return Err(DecoderError::CorruptedMedia(
            "video stream has zero dimensions".to_string(),
        ));
    }

    let r_fps = stream.get("r_frame_rate").and_then(|v| v.as_str()).unwrap_or("");
    let avg_fps = stream.get("avg_frame_rate").and_then(|v| v.as_str()).unwrap_or("");
    let fps_str = if !r_fps.is_empty() && r_fps != "0/0" {
        r_fps
    } else if !avg_fps.is_empty() && avg_fps != "0/0" {
        avg_fps
    } else {
        "30/1"
    };
    let fps = parse_rational_fps(fps_str);

    let duration_sec = parsed
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0);

    let color_space = stream
        .get("color_space")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown"))
        .map(str::to_ascii_lowercase);
    let color_range = stream
        .get("color_range")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown"))
        .map(str::to_ascii_lowercase);

    Ok(ProbedVideoStream {
        codec,
        width,
        height,
        fps,
        duration_ms: (duration_sec * 1000.0).round() as u64,
        color_space,
        color_range,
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
            "stream=codec_name,width,height,r_frame_rate,avg_frame_rate,color_space,color_range:format=duration",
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
        PixelFormat::P010 => "p010le",
        PixelFormat::Yuv420p => "yuv420p",
        PixelFormat::Bgra8 => "bgra",
        PixelFormat::Rgba8 => "rgba",
        // Block-compressed HAP frames bypass FFmpeg; fallback format is BGRA.
        PixelFormat::HapBc1 | PixelFormat::HapBc3 | PixelFormat::HapYcocg => "bgra",
    }
}

/// Computes bounded FFmpeg software-decode thread count from logical CPU count.
/// Clamps to `2..=8` so dual-core laptops stay responsive while multi-core rigs decode 4K cleanly.
pub fn software_decode_threads(available_cores: usize) -> usize {
    available_cores.clamp(2, 8)
}

/// Detects logical CPU count for FFmpeg software-decode threading.
pub fn detect_software_decode_threads() -> usize {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2);
    software_decode_threads(cores)
}

/// Builds deterministic FFmpeg decode arguments with an explicit software-decode thread count.
pub fn build_ffmpeg_decode_args_with_threads(
    file_path: &str,
    backend: DecoderBackendKind,
    format: PixelFormat,
    seek_ms: u64,
    sw_threads: usize,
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
    } else if backend == DecoderBackendKind::SoftwareFallback {
        args.push("-threads".to_string());
        args.push(software_decode_threads(sw_threads).to_string());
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

/// Builds deterministic FFmpeg decode arguments for piping raw video frames.
pub fn build_ffmpeg_decode_args(
    file_path: &str,
    backend: DecoderBackendKind,
    format: PixelFormat,
    seek_ms: u64,
) -> Vec<String> {
    build_ffmpeg_decode_args_with_threads(
        file_path,
        backend,
        format,
        seek_ms,
        detect_software_decode_threads(),
    )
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
        DecoderBackendKind::NativeHapGpu => PixelFormat::HapYcocg,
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
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| DecoderError::BackendUnavailable(format!("ffmpeg spawn failed: {}", e)))
}

fn append_stderr_tail(buf: &mut Vec<u8>, chunk: &[u8], max_bytes: usize) {
    if max_bytes == 0 || chunk.is_empty() {
        return;
    }
    if chunk.len() >= max_bytes {
        buf.clear();
        buf.extend_from_slice(&chunk[chunk.len() - max_bytes..]);
        return;
    }
    let overflow = (buf.len() + chunk.len()).saturating_sub(max_bytes);
    if overflow > 0 {
        buf.drain(0..overflow);
    }
    buf.extend_from_slice(chunk);
}

fn should_loop_after_eof(loop_enabled: bool, frames_from_child: u64) -> bool {
    loop_enabled && frames_from_child > 0
}

struct StderrCapture {
    tail: Arc<Mutex<Vec<u8>>>,
    join: Option<JoinHandle<()>>,
}

impl StderrCapture {
    fn spawn(stderr: Option<ChildStderr>) -> Option<Self> {
        let mut reader = stderr?;
        let tail = Arc::new(Mutex::new(Vec::new()));
        let tail_clone = Arc::clone(&tail);
        let join = thread::Builder::new()
            .name("vjexa-ffmpeg-stderr".to_string())
            .spawn(move || {
                let mut tmp = [0u8; 1024];
                loop {
                    match reader.read(&mut tmp) {
                        Ok(0) => break,
                        Ok(n) => {
                            if let Ok(mut buf) = tail_clone.lock() {
                                append_stderr_tail(&mut buf, &tmp[..n], MAX_STDERR_TAIL_BYTES);
                            }
                        }
                        Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
            })
            .ok();
        Some(Self { tail, join })
    }

    fn finish_and_read(&mut self) -> String {
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
        let bytes = self.tail.lock().map(|b| b.clone()).unwrap_or_default();
        String::from_utf8_lossy(&bytes).trim().to_string()
    }
}

impl Drop for StderrCapture {
    fn drop(&mut self) {
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
    }
}

fn terminate_child(child: &mut Option<Child>) {
    if let Some(mut proc) = child.take() {
        let _ = proc.kill();
        let _ = proc.wait();
    }
}

fn wrap_stdout_reader(child: &mut Child, frame_bytes: usize) -> Option<BufReader<ChildStdout>> {
    let stdout = child.stdout.take()?;
    let cap = frame_bytes.clamp(256 * 1024, 4 * 1024 * 1024);
    Some(BufReader::with_capacity(cap, stdout))
}

struct ActiveSession {
    path: String,
    stream: ProbedVideoStream,
    backend: DecoderBackendKind,
    format: PixelFormat,
    frame_bytes: usize,
    /// Exact frame duration in microseconds (`1_000_000.0 / fps`) so fractional FPS never drifts.
    frame_duration_us: f64,
    /// Monotonic next frame PTS in microseconds.
    next_pts_us: f64,
    frames_from_child: u64,
    child: Option<Child>,
    stdout_reader: Option<BufReader<ChildStdout>>,
    stderr_capture: Option<StderrCapture>,
    #[cfg(feature = "hap")]
    hap_reader: Option<HapDemuxReader>,
    #[cfg(feature = "hap")]
    hap_packet_scratch: Vec<u8>,
    d3d11va_allowed: bool,
    tried_sw_fallback: bool,
    app_managed_dir: Option<PathBuf>,
}

impl ActiveSession {
    #[cfg(feature = "hap")]
    fn is_hap_active(&self) -> bool {
        self.hap_reader.is_some()
    }

    #[cfg(not(feature = "hap"))]
    fn is_hap_active(&self) -> bool {
        false
    }

    fn restart_pipe(&mut self, seek_ms: u64) -> Result<(), DecoderError> {
        #[cfg(feature = "hap")]
        if let Some(hap) = self.hap_reader.as_mut() {
            hap.seek_ms(seek_ms);
            self.next_pts_us = (seek_ms as f64) * 1000.0;
            self.frames_from_child = 0;
            return Ok(());
        }
        let _ = self.shutdown();
        self.next_pts_us = (seek_ms as f64) * 1000.0;
        self.frames_from_child = 0;
        let mut child = spawn_ffmpeg_pipe(
            &self.path,
            self.backend,
            self.format,
            seek_ms,
            self.app_managed_dir.as_deref(),
        )?;
        self.stderr_capture = StderrCapture::spawn(child.stderr.take());
        self.stdout_reader = wrap_stdout_reader(&mut child, self.frame_bytes);
        self.child = Some(child);
        Ok(())
    }

    fn shutdown(&mut self) -> String {
        #[cfg(feature = "hap")]
        {
            self.hap_reader = None;
            self.hap_packet_scratch.clear();
        }
        self.stdout_reader = None;
        terminate_child(&mut self.child);
        if let Some(mut cap) = self.stderr_capture.take() {
            cap.finish_and_read()
        } else {
            String::new()
        }
    }
}

impl Drop for ActiveSession {
    fn drop(&mut self) {
        let _ = self.shutdown();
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
        pending_frame: &mut Option<DecodedFrame>,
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
                start_ms,
            } => {
                if let Some(f) = pending_frame.take() {
                    frames.recycle_frame(f);
                }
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
                    start_ms,
                    clock,
                    frames,
                    status,
                    hw_probe,
                    app_managed_dir,
                );
            }
            DecoderCommand::Play => {
                if let Some(active) = session.as_mut() {
                    if !active.is_hap_active() && active.child.is_none() {
                        let was_eos = status
                            .lock()
                            .map(|s| s.state == DecoderState::EndOfStream)
                            .unwrap_or(false);
                        let start_ms = if was_eos {
                            if let Some(f) = pending_frame.take() {
                                frames.recycle_frame(f);
                            }
                            let epoch = clock.seek_to(0);
                            frames.retain_epoch(epoch);
                            if let Ok(mut s) = status.lock() {
                                s.position_ms = 0;
                                s.seek_epoch = epoch;
                            }
                            0
                        } else {
                            clock.position_ms()
                        };
                        if let Err(err) = active.restart_pipe(start_ms) {
                            if let Ok(mut s) = status.lock() {
                                s.state = DecoderState::Error;
                                s.decoder_fps = 0.0;
                                s.last_error = Some(err.to_string());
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
                    s.decoder_fps = 0.0;
                    if s.state == DecoderState::Playing {
                        s.state = DecoderState::Paused;
                    }
                }
            }
            DecoderCommand::Seek { position_ms } => {
                if let Some(f) = pending_frame.take() {
                    frames.recycle_frame(f);
                }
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
                        clock.set_playing(false);
                        if let Ok(mut s) = status.lock() {
                            s.state = DecoderState::Error;
                            s.decoder_fps = 0.0;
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
                if let Some(f) = pending_frame.take() {
                    frames.recycle_frame(f);
                }
                clock.set_playing(false);
                let epoch = clock.seek_to(0);
                if let Some(active) = session.as_mut() {
                    active.shutdown();
                    active.next_pts_us = 0.0;
                    active.frames_from_child = 0;
                }
                frames.retain_epoch(epoch);
                frames.clear();
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Stopped;
                    s.position_ms = 0;
                    s.seek_epoch = epoch;
                    s.decoder_fps = 0.0;
                }
            }
            DecoderCommand::Shutdown => {
                if let Some(f) = pending_frame.take() {
                    frames.recycle_frame(f);
                }
                if let Some(mut active) = session.take() {
                    active.shutdown();
                }
                frames.close();
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Stopped;
                    s.decoder_fps = 0.0;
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
        let mut pending_frame: Option<DecodedFrame> = None;
        let mut clock = AvSyncClock::default();
        let mut last_tick = Instant::now();
        let mut fps_window_start = Instant::now();
        let mut fps_window_frames = 0u64;

        loop {
            let drain_timeout = if clock.is_playing() && session.is_some() {
                Duration::from_millis(1)
            } else if session.is_none() {
                Duration::from_millis(50)
            } else {
                Duration::from_millis(25)
            };

            match rx.recv_timeout(drain_timeout) {
                Ok(cmd) => {
                    let keep_running = Self::apply_command(
                        cmd,
                        &mut session,
                        &mut pending_frame,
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

            // Drain any extra queued commands promptly before blocking on frame read or queue space.
            while let Ok(cmd) = rx.try_recv() {
                let keep_running = Self::apply_command(
                    cmd,
                    &mut session,
                    &mut pending_frame,
                    &mut clock,
                    &frames,
                    &status,
                    &mut hw_probe,
                    app_managed_dir.as_deref(),
                );
                if !keep_running {
                    if let Some(f) = pending_frame.take() {
                        frames.recycle_frame(f);
                    }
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

            // Natural OS backpressure: if the bounded queue is full because the presenter is
            // pacing frames in real time, hold the already-decoded frame here and wait briefly
            // so FFmpeg pauses automatically instead of racing ahead or churning allocations.
            if let Some(frame) = pending_frame.take() {
                match frames.push_blocking_timeout(frame, Duration::from_millis(12)) {
                    Ok(_) => {}
                    Err(still_pending) => {
                        pending_frame = Some(still_pending);
                        continue;
                    }
                }
            }

            let Some(active) = session.as_mut() else {
                continue;
            };

            #[cfg(feature = "hap")]
            if let Some(hap) = active.hap_reader.as_mut() {
                match hap.next_packet(&mut active.hap_packet_scratch) {
                    Ok(entry) => {
                        let mut buf = frames.take_buffer(active.frame_bytes);
                        match decode_hap_frame_into(
                            &active.hap_packet_scratch,
                            active.stream.width,
                            active.stream.height,
                            &mut buf,
                        ) {
                            Ok(variant) => {
                                let fmt = match variant {
                                    HapVariant::HapRgb => PixelFormat::HapBc1,
                                    HapVariant::HapAlpha => PixelFormat::HapBc3,
                                    HapVariant::HapQ => PixelFormat::HapYcocg,
                                };
                                active.format = fmt;
                                active.frame_bytes = buf.len();
                                active.next_pts_us =
                                    entry.pts_us.saturating_add(entry.duration_us) as f64;
                                active.frames_from_child =
                                    active.frames_from_child.saturating_add(1);

                                let frame = DecodedFrame::cpu_frame_us(
                                    entry.pts_us,
                                    entry.duration_us,
                                    active.stream.width,
                                    active.stream.height,
                                    fmt,
                                    clock.seek_epoch(),
                                    buf,
                                );

                                fps_window_frames = fps_window_frames.saturating_add(1);
                                let window_elapsed = fps_window_start.elapsed().as_secs_f64();
                                let updated_fps = if window_elapsed >= 0.5 {
                                    let fps = (fps_window_frames as f64) / window_elapsed;
                                    fps_window_start = Instant::now();
                                    fps_window_frames = 0;
                                    Some(fps)
                                } else {
                                    None
                                };
                                if let Ok(mut s) = status.lock() {
                                    s.position_ms = entry.pts_us / 1000;
                                    s.decoded_frames = s.decoded_frames.saturating_add(1);
                                    s.active_pixel_format = Some(fmt);
                                    s.state = DecoderState::Playing;
                                    if let Some(fps) = updated_fps {
                                        s.decoder_fps = fps;
                                    }
                                }
                                match frames.push_blocking_timeout(frame, Duration::from_millis(12)) {
                                    Ok(_) => {}
                                    Err(held) => pending_frame = Some(held),
                                }
                            }
                            Err(hap_err) => {
                                frames.recycle_buffer(buf);
                                let resume_ms = (active.next_pts_us / 1000.0).max(0.0).round() as u64;
                                active.hap_reader = None;
                                active.hap_packet_scratch.clear();
                                active.backend = if active.d3d11va_allowed {
                                    DecoderBackendKind::D3d11vaHardware
                                } else {
                                    DecoderBackendKind::SoftwareFallback
                                };
                                active.format = preferred_frame_format(active.backend);
                                active.frame_bytes = active
                                    .format
                                    .expected_byte_len(active.stream.width, active.stream.height)
                                    .unwrap_or(active.frame_bytes);
                                active.tried_sw_fallback =
                                    active.backend == DecoderBackendKind::SoftwareFallback;
                                let reason = format!(
                                    "Native HAP decode failed ({}); falling back to FFmpeg pipe.",
                                    hap_err
                                );
                                match active.restart_pipe(resume_ms) {
                                    Ok(()) => {
                                        if let Ok(mut s) = status.lock() {
                                            s.backend = active.backend;
                                            s.active_pixel_format = Some(active.format);
                                            s.fallback_reason = Some(reason);
                                        }
                                    }
                                    Err(ff_err) => {
                                        clock.set_playing(false);
                                        if let Ok(mut s) = status.lock() {
                                            s.state = DecoderState::Error;
                                            s.decoder_fps = 0.0;
                                            s.last_error = Some(ff_err.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Err(super::hap_decoder::HapError::EndOfStream) => {
                        if should_loop_after_eof(loop_enabled, active.frames_from_child) {
                            let epoch = clock.seek_to(0);
                            frames.retain_epoch(epoch);
                            hap.seek_start();
                            active.next_pts_us = 0.0;
                            if let Ok(mut s) = status.lock() {
                                s.position_ms = 0;
                                s.seek_epoch = epoch;
                                s.state = DecoderState::Playing;
                            }
                        } else {
                            clock.set_playing(false);
                            if let Ok(mut s) = status.lock() {
                                s.state = DecoderState::EndOfStream;
                                s.decoder_fps = 0.0;
                            }
                        }
                    }
                    Err(hap_err) => {
                        let resume_ms = (active.next_pts_us / 1000.0).max(0.0).round() as u64;
                        active.hap_reader = None;
                        active.hap_packet_scratch.clear();
                        active.backend = if active.d3d11va_allowed {
                            DecoderBackendKind::D3d11vaHardware
                        } else {
                            DecoderBackendKind::SoftwareFallback
                        };
                        active.format = preferred_frame_format(active.backend);
                        active.frame_bytes = active
                            .format
                            .expected_byte_len(active.stream.width, active.stream.height)
                            .unwrap_or(active.frame_bytes);
                        active.tried_sw_fallback =
                            active.backend == DecoderBackendKind::SoftwareFallback;
                        let reason = format!(
                            "Native HAP demux error ({}); falling back to FFmpeg pipe.",
                            hap_err
                        );
                        match active.restart_pipe(resume_ms) {
                            Ok(()) => {
                                if let Ok(mut s) = status.lock() {
                                    s.backend = active.backend;
                                    s.active_pixel_format = Some(active.format);
                                    s.fallback_reason = Some(reason);
                                }
                            }
                            Err(ff_err) => {
                                clock.set_playing(false);
                                if let Ok(mut s) = status.lock() {
                                    s.state = DecoderState::Error;
                                    s.decoder_fps = 0.0;
                                    s.last_error = Some(ff_err.to_string());
                                }
                            }
                        }
                    }
                }
                continue;
            }

            let Some(reader) = active.stdout_reader.as_mut() else {
                continue;
            };

            let mut buf = frames.take_buffer(active.frame_bytes);
            match read_full_frame(reader, &mut buf) {
                Ok(true) => {
                    let pts_us = active.next_pts_us.max(0.0).round() as u64;
                    let dur_us = active.frame_duration_us.round().max(1000.0) as u64;
                    active.next_pts_us += active.frame_duration_us;
                    active.frames_from_child = active.frames_from_child.saturating_add(1);

                    let frame = DecodedFrame::cpu_frame_us(
                        pts_us,
                        dur_us,
                        active.stream.width,
                        active.stream.height,
                        active.format,
                        clock.seek_epoch(),
                        buf,
                    );

                    fps_window_frames = fps_window_frames.saturating_add(1);
                    let window_elapsed = fps_window_start.elapsed().as_secs_f64();
                    let updated_fps = if window_elapsed >= 0.5 {
                        let fps = (fps_window_frames as f64) / window_elapsed;
                        fps_window_start = Instant::now();
                        fps_window_frames = 0;
                        Some(fps)
                    } else {
                        None
                    };

                    if let Ok(mut s) = status.lock() {
                        s.position_ms = pts_us / 1000;
                        s.decoded_frames = s.decoded_frames.saturating_add(1);
                        s.active_pixel_format = Some(active.format);
                        s.state = DecoderState::Playing;
                        if let Some(fps) = updated_fps {
                            s.decoder_fps = fps;
                        }
                    }

                    match frames.push_blocking_timeout(frame, Duration::from_millis(12)) {
                        Ok(_) => {}
                        Err(held) => {
                            pending_frame = Some(held);
                        }
                    }
                }
                Ok(false) => {
                    frames.recycle_buffer(buf);
                    // Clean EOF (or failed HW init before first frame).
                    let frames_decoded = active.frames_from_child;
                    let failed_hw_early = active.backend == DecoderBackendKind::D3d11vaHardware
                        && active.d3d11va_allowed
                        && !active.tried_sw_fallback
                        && frames_decoded == 0;
                    let stderr_tail = active.shutdown();

                    if failed_hw_early {
                        active.tried_sw_fallback = true;
                        active.backend = DecoderBackendKind::SoftwareFallback;
                        active.format = preferred_frame_format(active.backend);
                        active.frame_bytes = active
                            .format
                            .expected_byte_len(active.stream.width, active.stream.height)
                            .unwrap_or(active.frame_bytes);
                        let resume_ms = (active.next_pts_us / 1000.0).max(0.0).round() as u64;
                        let reason = if stderr_tail.is_empty() {
                            "D3D11VA failed before first frame; using software decode.".to_string()
                        } else {
                            format!(
                                "D3D11VA failed before first frame ({}); using software decode.",
                                stderr_tail
                            )
                        };
                        match active.restart_pipe(resume_ms) {
                            Ok(()) => {
                                if let Ok(mut s) = status.lock() {
                                    s.backend = active.backend;
                                    s.active_pixel_format = Some(active.format);
                                    s.fallback_reason = Some(reason);
                                }
                            }
                            Err(err) => {
                                clock.set_playing(false);
                                if let Ok(mut s) = status.lock() {
                                    s.state = DecoderState::Error;
                                    s.decoder_fps = 0.0;
                                    s.last_error = Some(err.to_string());
                                }
                            }
                        }
                    } else if should_loop_after_eof(loop_enabled, frames_decoded) {
                        let epoch = clock.seek_to(0);
                        frames.retain_epoch(epoch);
                        match active.restart_pipe(0) {
                            Ok(()) => {
                                if let Ok(mut s) = status.lock() {
                                    s.position_ms = 0;
                                    s.seek_epoch = epoch;
                                    s.state = DecoderState::Playing;
                                }
                            }
                            Err(err) => {
                                clock.set_playing(false);
                                if let Ok(mut s) = status.lock() {
                                    s.state = DecoderState::Error;
                                    s.decoder_fps = 0.0;
                                    s.last_error = Some(err.to_string());
                                }
                            }
                        }
                    } else if frames_decoded == 0 {
                        clock.set_playing(false);
                        let detail = if stderr_tail.is_empty() {
                            "FFmpeg exited before producing any video frames.".to_string()
                        } else {
                            format!("FFmpeg produced no video frames: {}", stderr_tail)
                        };
                        if let Ok(mut s) = status.lock() {
                            s.state = DecoderState::Error;
                            s.decoder_fps = 0.0;
                            s.last_error = Some(detail);
                        }
                    } else {
                        clock.set_playing(false);
                        if let Ok(mut s) = status.lock() {
                            s.state = DecoderState::EndOfStream;
                            s.decoder_fps = 0.0;
                        }
                    }
                }
                Err(err) => {
                    frames.recycle_buffer(buf);
                    let can_fallback_hw = active.backend == DecoderBackendKind::D3d11vaHardware
                        && active.d3d11va_allowed
                        && !active.tried_sw_fallback;
                    let stderr_tail = active.shutdown();

                    if can_fallback_hw {
                        active.tried_sw_fallback = true;
                        active.backend = DecoderBackendKind::SoftwareFallback;
                        active.format = preferred_frame_format(active.backend);
                        active.frame_bytes = active
                            .format
                            .expected_byte_len(active.stream.width, active.stream.height)
                            .unwrap_or(active.frame_bytes);
                        let resume_ms = (active.next_pts_us / 1000.0).max(0.0).round() as u64;
                        let reason = if stderr_tail.is_empty() {
                            format!("D3D11VA read error ({}); using software decode.", err)
                        } else {
                            format!(
                                "D3D11VA read error ({}: {}); using software decode.",
                                err, stderr_tail
                            )
                        };
                        match active.restart_pipe(resume_ms) {
                            Ok(()) => {
                                if let Ok(mut s) = status.lock() {
                                    s.backend = active.backend;
                                    s.active_pixel_format = Some(active.format);
                                    s.fallback_reason = Some(reason);
                                }
                            }
                            Err(sw_err) => {
                                clock.set_playing(false);
                                if let Ok(mut s) = status.lock() {
                                    s.state = DecoderState::Error;
                                    s.decoder_fps = 0.0;
                                    s.last_error = Some(sw_err.to_string());
                                }
                            }
                        }
                    } else {
                        clock.set_playing(false);
                        let detail = if stderr_tail.is_empty() {
                            err.to_string()
                        } else {
                            format!("{} ({})", err, stderr_tail)
                        };
                        if let Ok(mut s) = status.lock() {
                            s.state = DecoderState::Error;
                            s.decoder_fps = 0.0;
                            s.last_error = Some(detail);
                        }
                    }
                }
            }
        }

        if let Some(f) = pending_frame.take() {
            frames.recycle_frame(f);
        }
        if let Some(mut active) = session.take() {
            active.shutdown();
        }
        frames.close();
    }

    #[allow(clippy::too_many_arguments)]
    fn open_session(
        raw_path: &str,
        prefer_hw: bool,
        autoplay: bool,
        loop_enabled: bool,
        start_ms: u64,
        clock: &mut AvSyncClock,
        frames: &Arc<DecodedFrameQueue>,
        status: &Arc<Mutex<DecoderStatus>>,
        hw_probe: &FfmpegHwProbe,
        app_managed_dir: Option<&Path>,
    ) -> Option<ActiveSession> {
        clock.set_playing(false);
        if let Ok(mut s) = status.lock() {
            s.state = DecoderState::Opening;
            s.last_error = None;
            s.fallback_reason = None;
            s.decoded_frames = 0;
            s.decoder_fps = 0.0;
            s.loop_enabled = loop_enabled;
        }

        let validated = match validate_media_path(raw_path) {
            Ok(p) => p,
            Err(err) => {
                if let Ok(mut s) = status.lock() {
                    s.state = DecoderState::Error;
                    s.backend = DecoderBackendKind::Unavailable;
                    s.active_pixel_format = None;
                    s.last_error = Some(err.to_string());
                }
                return None;
            }
        };

        #[cfg(feature = "hap")]
        if is_hap_file_candidate(&validated) {
            if let Ok(mut hap) = HapDemuxReader::open(&validated) {
                let fmt = match hap.index.variant {
                    HapVariant::HapRgb => PixelFormat::HapBc1,
                    HapVariant::HapAlpha => PixelFormat::HapBc3,
                    HapVariant::HapQ => PixelFormat::HapYcocg,
                };
                if let Some(frame_bytes) = fmt.expected_byte_len(hap.index.width, hap.index.height) {
                    let clamped_start_ms = if hap.index.duration_ms > 0 {
                        start_ms.min(hap.index.duration_ms.saturating_sub(50))
                    } else {
                        start_ms
                    };
                    hap.seek_ms(clamped_start_ms);
                    let frame_duration_us = 1_000_000.0 / hap.index.fps.max(1.0);
                    let epoch = clock.seek_to(clamped_start_ms);
                    frames.retain_epoch(epoch);
                    clock.set_playing(autoplay);
                    let stream = ProbedVideoStream {
                        codec: hap.index.variant.codec_label().to_string(),
                        width: hap.index.width,
                        height: hap.index.height,
                        fps: hap.index.fps,
                        duration_ms: hap.index.duration_ms,
                        color_space: None,
                        color_range: None,
                    };
                    if let Ok(mut s) = status.lock() {
                        s.state = if autoplay {
                            DecoderState::Playing
                        } else {
                            DecoderState::Paused
                        };
                        s.backend = DecoderBackendKind::NativeHapGpu;
                        s.path = Some(validated.clone());
                        s.codec = Some(stream.codec.clone());
                        s.width = stream.width;
                        s.height = stream.height;
                        s.fps = stream.fps;
                        s.duration_ms = stream.duration_ms;
                        s.position_ms = clamped_start_ms;
                        s.seek_epoch = epoch;
                        s.active_pixel_format = Some(fmt);
                        s.fallback_reason = None;
                        s.last_error = None;
                    }
                    return Some(ActiveSession {
                        path: validated,
                        stream,
                        backend: DecoderBackendKind::NativeHapGpu,
                        format: fmt,
                        frame_bytes,
                        frame_duration_us,
                        next_pts_us: (clamped_start_ms as f64) * 1000.0,
                        frames_from_child: 0,
                        child: None,
                        stdout_reader: None,
                        stderr_capture: None,
                        hap_reader: Some(hap),
                        hap_packet_scratch: Vec::new(),
                        d3d11va_allowed: hw_probe.d3d11va_listed,
                        tried_sw_fallback: false,
                        app_managed_dir: app_managed_dir.map(Path::to_path_buf),
                    });
                }
            }
        }

        if !hw_probe.ffmpeg_found {
            let err = DecoderError::BackendUnavailable(
                "FFmpeg runtime was not found (bundled, auto-installed, or on PATH).".to_string(),
            );
            if let Ok(mut s) = status.lock() {
                s.state = DecoderState::Error;
                s.backend = DecoderBackendKind::Unavailable;
                s.path = Some(validated);
                s.active_pixel_format = None;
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
                    s.active_pixel_format = None;
                    s.last_error = Some(err.to_string());
                }
                return None;
            }
        };

        let clamped_start_ms = if stream.duration_ms > 0 {
            start_ms.min(stream.duration_ms.saturating_sub(50))
        } else {
            start_ms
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

        let frame_duration_us = 1_000_000.0 / stream.fps.max(1.0);
        let epoch = clock.seek_to(clamped_start_ms);
        frames.retain_epoch(epoch);
        clock.set_playing(autoplay);

        if !autoplay {
            if let Ok(mut s) = status.lock() {
                s.state = DecoderState::Paused;
                s.backend = backend;
                s.path = Some(validated.clone());
                s.codec = Some(stream.codec.clone());
                s.width = stream.width;
                s.height = stream.height;
                s.fps = stream.fps;
                s.duration_ms = stream.duration_ms;
                s.position_ms = clamped_start_ms;
                s.seek_epoch = epoch;
                s.active_pixel_format = Some(format);
                s.fallback_reason = fallback;
                s.last_error = None;
            }
            return Some(ActiveSession {
                path: validated,
                stream,
                backend,
                format,
                frame_bytes,
                frame_duration_us,
                next_pts_us: (clamped_start_ms as f64) * 1000.0,
                frames_from_child: 0,
                child: None,
                stdout_reader: None,
                stderr_capture: None,
                #[cfg(feature = "hap")]
                hap_reader: None,
                #[cfg(feature = "hap")]
                hap_packet_scratch: Vec::new(),
                d3d11va_allowed: hw_probe.d3d11va_listed,
                tried_sw_fallback: backend == DecoderBackendKind::SoftwareFallback,
                app_managed_dir: app_managed_dir.map(Path::to_path_buf),
            });
        }

        let mut child =
            match spawn_ffmpeg_pipe(&validated, backend, format, clamped_start_ms, app_managed_dir) {
                Ok(c) => c,
                Err(err) if backend == DecoderBackendKind::D3d11vaHardware => {
                    backend = DecoderBackendKind::SoftwareFallback;
                    format = preferred_frame_format(backend);
                    frame_bytes = format
                        .expected_byte_len(stream.width, stream.height)
                        .unwrap_or(frame_bytes);
                    fallback =
                        Some(format!("D3D11VA spawn failed: {}; using software decode", err));
                    match spawn_ffmpeg_pipe(
                        &validated,
                        backend,
                        format,
                        clamped_start_ms,
                        app_managed_dir,
                    ) {
                        Ok(c) => c,
                        Err(sw_err) => {
                            clock.set_playing(false);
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
                    clock.set_playing(false);
                    if let Ok(mut s) = status.lock() {
                        s.state = DecoderState::Error;
                        s.backend = DecoderBackendKind::Unavailable;
                        s.last_error = Some(err.to_string());
                    }
                    return None;
                }
            };

        if let Ok(mut s) = status.lock() {
            s.state = DecoderState::Playing;
            s.backend = backend;
            s.path = Some(validated.clone());
            s.codec = Some(stream.codec.clone());
            s.width = stream.width;
            s.height = stream.height;
            s.fps = stream.fps;
            s.duration_ms = stream.duration_ms;
            s.position_ms = clamped_start_ms;
            s.seek_epoch = epoch;
            s.active_pixel_format = Some(format);
            s.fallback_reason = fallback;
            s.last_error = None;
        }

        let stderr_capture = StderrCapture::spawn(child.stderr.take());
        let stdout_reader = wrap_stdout_reader(&mut child, frame_bytes);
        Some(ActiveSession {
            path: validated,
            stream,
            backend,
            format,
            frame_bytes,
            frame_duration_us,
            next_pts_us: (clamped_start_ms as f64) * 1000.0,
            frames_from_child: 0,
            child: Some(child),
            stdout_reader,
            stderr_capture,
            #[cfg(feature = "hap")]
            hap_reader: None,
            #[cfg(feature = "hap")]
            hap_packet_scratch: Vec::new(),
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

        let sw_args = build_ffmpeg_decode_args_with_threads(
            "clip.webm",
            DecoderBackendKind::SoftwareFallback,
            PixelFormat::Yuv420p,
            0,
            16,
        );
        assert!(!sw_args.contains(&"-hwaccel".to_string()));
        assert!(!sw_args.contains(&"-ss".to_string()));
        assert!(sw_args.contains(&"yuv420p".to_string()));
        let t_idx = sw_args
            .iter()
            .position(|a| a == "-threads")
            .expect("-threads must be emitted");
        assert_eq!(sw_args[t_idx + 1], "8");
        assert_eq!(ffmpeg_pix_fmt(PixelFormat::P010), "p010le");
    }

    #[test]
    fn software_decode_threads_clamps_and_parses_color_metadata() {
        assert_eq!(software_decode_threads(1), 2);
        assert_eq!(software_decode_threads(2), 2);
        assert_eq!(software_decode_threads(4), 4);
        assert_eq!(software_decode_threads(16), 8);

        let bt2020_json = r#"{
            "streams": [{
                "codec_name": "hevc",
                "width": 3840,
                "height": 2160,
                "r_frame_rate": "60/1",
                "color_space": "BT2020NC",
                "color_range": "PC"
            }],
            "format": { "duration": "2.0" }
        }"#;
        let probed = parse_ffprobe_video_json(bt2020_json).expect("color metadata should parse");
        assert_eq!(probed.color_space.as_deref(), Some("bt2020nc"));
        assert_eq!(probed.color_range.as_deref(), Some("pc"));

        let unknown_json = r#"{
            "streams": [{
                "codec_name": "h264",
                "width": 1920,
                "height": 1080,
                "r_frame_rate": "30/1",
                "color_space": "unknown",
                "color_range": ""
            }],
            "format": { "duration": "1.0" }
        }"#;
        let unknown = parse_ffprobe_video_json(unknown_json).expect("unknown metadata should parse");
        assert!(unknown.color_space.is_none());
        assert!(unknown.color_range.is_none());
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
                start_ms: 0,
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

    #[test]
    fn append_stderr_tail_bounds_memory() {
        let mut buf = Vec::new();
        append_stderr_tail(&mut buf, b"abcdef", 8);
        assert_eq!(buf, b"abcdef");
        append_stderr_tail(&mut buf, b"1234", 8);
        assert_eq!(buf, b"cdef1234");
        append_stderr_tail(&mut buf, b"0123456789", 4);
        assert_eq!(buf, b"6789");
    }

    #[test]
    fn empty_eof_never_triggers_loop_restart() {
        assert!(!should_loop_after_eof(true, 0));
        assert!(!should_loop_after_eof(false, 12));
        assert!(should_loop_after_eof(true, 1));
    }
}
