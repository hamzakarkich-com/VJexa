//! Bounded frame queue and monotonic A/V synchronization clock.
//!
//! Designed for both integrated GPUs (tight memory budgets) and dedicated GPUs
//! (deeper lookahead without unbounded heap growth).

use std::collections::VecDeque;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// Pixel layout carried by a decoded frame metadata/payload entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum PixelFormat {
    /// Hardware-friendly 4:2:0 semi-planar format (D3D11VA native output).
    Nv12,
    /// Hardware-friendly 10-bit 4:2:0 semi-planar format (D3D11VA P010 native output).
    P010,
    /// Planar 4:2:0 software decoder output.
    Yuv420p,
    /// Packed 32-bit BGRA (DXGI_FORMAT_B8G8R8A8_UNORM).
    Bgra8,
    /// Packed 32-bit RGBA.
    Rgba8,
    /// Block-compressed DXT1 / `DXGI_FORMAT_BC1_UNORM` (HAP RGB, 8 bytes per 4×4 block).
    HapBc1,
    /// Block-compressed DXT5 / `DXGI_FORMAT_BC3_UNORM` (HAP Alpha, 16 bytes per 4×4 block).
    HapBc3,
    /// Block-compressed DXT5 YCoCg / `DXGI_FORMAT_BC3_UNORM` (HAP Q, decoded via HLSL).
    HapYcocg,
}

impl PixelFormat {
    /// Estimates tight byte size for a frame of the given dimensions.
    pub fn expected_byte_len(self, width: u32, height: u32) -> Option<usize> {
        let bytes = match self {
            Self::Nv12 | Self::Yuv420p => {
                // 12 bits per pixel (Y plane + half-res UV planes), rounded up.
                let pixels = (width as u64).checked_mul(height as u64)?;
                pixels.checked_mul(3)?.checked_add(1)? / 2
            }
            Self::P010 => {
                // 24 bits per pixel (16-bit Y + half-res 16-bit UV).
                let pixels = (width as u64).checked_mul(height as u64)?;
                pixels.checked_mul(3)?
            }
            Self::Bgra8 | Self::Rgba8 => {
                let pixels = (width as u64).checked_mul(height as u64)?;
                pixels.checked_mul(4)?
            }
            Self::HapBc1 => {
                let bx = (width as u64).checked_add(3)? / 4;
                let by = (height as u64).checked_add(3)? / 4;
                bx.checked_mul(by)?.checked_mul(8)?
            }
            Self::HapBc3 | Self::HapYcocg => {
                let bx = (width as u64).checked_add(3)? / 4;
                let by = (height as u64).checked_add(3)? / 4;
                bx.checked_mul(by)?.checked_mul(16)?
            }
        };
        usize::try_from(bytes).ok()
    }

    pub fn is_block_compressed(self) -> bool {
        matches!(self, Self::HapBc1 | Self::HapBc3 | Self::HapYcocg)
    }
}

/// Decoded video frame with microsecond presentation timestamp and epoch tag for seeks.
#[derive(Debug, Clone)]
pub struct DecodedFrame {
    pub pts_ms: u64,
    pub duration_ms: u64,
    pub pts_us: u64,
    pub duration_us: u64,
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub seek_epoch: u64,
    pub hardware_surface: bool,
    pub byte_len: usize,
    pub data: Option<Vec<u8>>,
}

/// Lightweight metadata returned by `DecodedFrameQueue::peek_front_meta` without copying pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameTimingMeta {
    pub pts_us: u64,
    pub duration_us: u64,
    pub seek_epoch: u64,
    pub format: PixelFormat,
}

impl DecodedFrame {
    pub fn cpu_frame(
        pts_ms: u64,
        duration_ms: u64,
        width: u32,
        height: u32,
        format: PixelFormat,
        seek_epoch: u64,
        data: Vec<u8>,
    ) -> Self {
        Self::cpu_frame_us(
            pts_ms.saturating_mul(1000),
            duration_ms.saturating_mul(1000),
            width,
            height,
            format,
            seek_epoch,
            data,
        )
    }

    pub fn cpu_frame_us(
        pts_us: u64,
        duration_us: u64,
        width: u32,
        height: u32,
        format: PixelFormat,
        seek_epoch: u64,
        data: Vec<u8>,
    ) -> Self {
        let byte_len = data.len();
        Self {
            pts_ms: pts_us / 1000,
            duration_ms: (duration_us / 1000).max(1),
            pts_us,
            duration_us: duration_us.max(1000),
            width,
            height,
            format,
            seek_epoch,
            hardware_surface: false,
            byte_len,
            data: Some(data),
        }
    }

    pub fn gpu_surface_ref(
        pts_ms: u64,
        duration_ms: u64,
        width: u32,
        height: u32,
        format: PixelFormat,
        seek_epoch: u64,
    ) -> Self {
        Self {
            pts_ms,
            duration_ms,
            pts_us: pts_ms.saturating_mul(1000),
            duration_us: duration_ms.saturating_mul(1000).max(1000),
            width,
            height,
            format,
            seek_epoch,
            hardware_surface: true,
            byte_len: 0,
            data: None,
        }
    }

    pub fn timing_meta(&self) -> FrameTimingMeta {
        FrameTimingMeta {
            pts_us: self.pts_us,
            duration_us: self.duration_us,
            seek_epoch: self.seek_epoch,
            format: self.format,
        }
    }
}

/// Operational statistics reported by a bounded frame queue.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct QueueMetrics {
    pub depth: usize,
    pub peak_depth: usize,
    pub queued_bytes: usize,
    pub enqueued_frames: u64,
    pub dropped_frames: u64,
    pub closed: bool,
}

#[derive(Debug)]
struct QueueInner<T> {
    items: VecDeque<T>,
    queued_bytes: usize,
    peak_depth: usize,
    enqueued_frames: u64,
    dropped_frames: u64,
    closed: bool,
}

#[derive(Debug)]
struct BoundedQueueInner<T> {
    items: VecDeque<(T, usize)>,
    queued_bytes: usize,
    peak_depth: usize,
    enqueued_frames: u64,
    dropped_frames: u64,
    closed: bool,
}

/// Thread-safe bounded FIFO queue with frame-count and byte-budget caps.
#[derive(Debug)]
pub struct BoundedFrameQueue<T> {
    max_frames: usize,
    max_bytes: usize,
    inner: Mutex<BoundedQueueInner<T>>,
    not_empty: Condvar,
    not_full: Condvar,
}

impl<T> BoundedFrameQueue<T> {
    pub fn new(max_frames: usize, max_bytes: usize) -> Self {
        Self {
            max_frames: max_frames.max(1),
            max_bytes: max_bytes.max(1),
            inner: Mutex::new(BoundedQueueInner {
                items: VecDeque::with_capacity(max_frames.clamp(1, 32)),
                queued_bytes: 0,
                peak_depth: 0,
                enqueued_frames: 0,
                dropped_frames: 0,
                closed: false,
            }),
            not_empty: Condvar::new(),
            not_full: Condvar::new(),
        }
    }

    /// Pushes an item, dropping the oldest queued entry if limits are exceeded.
    /// Returns `false` if the queue is closed or the single item exceeds `max_bytes`.
    pub fn push_drop_oldest(&self, item: T, item_bytes: usize) -> bool {
        if item_bytes > self.max_bytes {
            let mut guard = match self.inner.lock() {
                Ok(g) => g,
                Err(_) => return false,
            };
            guard.dropped_frames = guard.dropped_frames.saturating_add(1);
            return false;
        }
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return false,
        };
        if guard.closed {
            return false;
        }
        while guard.items.len() >= self.max_frames
            || guard.queued_bytes.saturating_add(item_bytes) > self.max_bytes
        {
            if let Some((_, evicted_bytes)) = guard.items.pop_front() {
                guard.queued_bytes = guard.queued_bytes.saturating_sub(evicted_bytes);
                guard.dropped_frames = guard.dropped_frames.saturating_add(1);
            } else {
                break;
            }
        }
        guard.items.push_back((item, item_bytes));
        guard.queued_bytes = guard.queued_bytes.saturating_add(item_bytes);
        guard.enqueued_frames = guard.enqueued_frames.saturating_add(1);
        if guard.items.len() > guard.peak_depth {
            guard.peak_depth = guard.items.len();
        }
        self.not_empty.notify_one();
        true
    }

    /// Pops the oldest item without blocking.
    pub fn try_pop(&self) -> Option<T> {
        let mut guard = self.inner.lock().ok()?;
        let (item, item_bytes) = guard.items.pop_front()?;
        guard.queued_bytes = guard.queued_bytes.saturating_sub(item_bytes);
        self.not_full.notify_one();
        Some(item)
    }

    /// Waits up to `timeout` for an item or returns `None` if closed/timed out.
    pub fn pop_timeout(&self, timeout: Duration) -> Option<T> {
        let guard = self.inner.lock().ok()?;
        let (mut guard, _) = self
            .not_empty
            .wait_timeout_while(guard, timeout, |g| g.items.is_empty() && !g.closed)
            .ok()?;
        let (item, item_bytes) = guard.items.pop_front()?;
        guard.queued_bytes = guard.queued_bytes.saturating_sub(item_bytes);
        self.not_full.notify_one();
        Some(item)
    }

    /// Discards all queued items and resets byte accounting.
    pub fn clear(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.items.clear();
            guard.queued_bytes = 0;
            self.not_full.notify_all();
        }
    }

    /// Closes the queue and wakes all waiting threads.
    pub fn close(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.closed = true;
            guard.items.clear();
            guard.queued_bytes = 0;
            self.not_empty.notify_all();
            self.not_full.notify_all();
        }
    }

    pub fn metrics(&self) -> QueueMetrics {
        match self.inner.lock() {
            Ok(g) => QueueMetrics {
                depth: g.items.len(),
                peak_depth: g.peak_depth,
                queued_bytes: g.queued_bytes,
                enqueued_frames: g.enqueued_frames,
                dropped_frames: g.dropped_frames,
                closed: g.closed,
            },
            Err(_) => QueueMetrics {
                closed: true,
                ..QueueMetrics::default()
            },
        }
    }
}

/// Exact byte-tracked FIFO queue specialized for `DecodedFrame` with natural
/// backpressure (`not_full`) and a bounded reusable frame-buffer pool to eliminate
/// per-frame multi-megabyte heap allocations during steady-state playback.
#[derive(Debug)]
pub struct DecodedFrameQueue {
    max_frames: usize,
    max_bytes: usize,
    inner: Mutex<QueueInner<DecodedFrame>>,
    not_empty: Condvar,
    not_full: Condvar,
    pool: Mutex<Vec<Vec<u8>>>,
    min_epoch: std::sync::atomic::AtomicU64,
}

impl DecodedFrameQueue {
    pub fn new(max_frames: usize, max_bytes: usize) -> Self {
        Self {
            max_frames: max_frames.max(1),
            max_bytes: max_bytes.max(1),
            inner: Mutex::new(QueueInner {
                items: VecDeque::with_capacity(max_frames.clamp(1, 32)),
                queued_bytes: 0,
                peak_depth: 0,
                enqueued_frames: 0,
                dropped_frames: 0,
                closed: false,
            }),
            not_empty: Condvar::new(),
            not_full: Condvar::new(),
            pool: Mutex::new(Vec::with_capacity(max_frames.clamp(1, 8) + 2)),
            min_epoch: std::sync::atomic::AtomicU64::new(0),
        }
    }

    /// Takes a reusable buffer of exact length `len` from the pool if available,
    /// avoiding repeated MB allocations and zero-filling on every decoded frame.
    pub fn take_buffer(&self, len: usize) -> Vec<u8> {
        if let Ok(mut pool) = self.pool.lock() {
            if let Some(pos) = pool.iter().position(|b| b.len() == len) {
                return pool.swap_remove(pos);
            }
            if let Some(mut buf) = pool.pop() {
                if buf.capacity() >= len {
                    buf.resize(len, 0);
                    return buf;
                }
            }
        }
        vec![0u8; len]
    }

    /// Returns a buffer to the bounded pool for reuse by the decoder thread.
    pub fn recycle_buffer(&self, buf: Vec<u8>) {
        if buf.is_empty() || buf.len() > self.max_bytes {
            return;
        }
        let max_pool = self.max_frames.saturating_add(2).clamp(2, 10);
        if let Ok(mut pool) = self.pool.lock() {
            if pool.len() < max_pool {
                pool.push(buf);
            }
        }
    }

    /// Recycles a consumed or dropped `DecodedFrame`'s backing buffer.
    pub fn recycle_frame(&self, frame: DecodedFrame) {
        if let Some(buf) = frame.data {
            self.recycle_buffer(buf);
        }
    }

    /// Pushes a decoded frame, evicting the oldest frame when caps are reached.
    /// Legacy non-blocking push kept for callers/tests that explicitly want drop-oldest behavior.
    pub fn push(&self, frame: DecodedFrame) -> bool {
        let frame_bytes = frame.byte_len;
        if frame.seek_epoch < self.min_epoch.load(std::sync::atomic::Ordering::Acquire) {
            self.recycle_frame(frame);
            return false;
        }
        let mut evicted_bufs = Vec::new();
        let ok = {
            let mut guard = match self.inner.lock() {
                Ok(g) => g,
                Err(_) => return false,
            };
            if guard.closed {
                drop(guard);
                self.recycle_frame(frame);
                return false;
            }
            if frame_bytes > self.max_bytes {
                guard.dropped_frames = guard.dropped_frames.saturating_add(1);
                drop(guard);
                self.recycle_frame(frame);
                return false;
            }
            while guard.items.len() >= self.max_frames
                || guard.queued_bytes.saturating_add(frame_bytes) > self.max_bytes
            {
                if let Some(evicted) = guard.items.pop_front() {
                    guard.queued_bytes = guard.queued_bytes.saturating_sub(evicted.byte_len);
                    guard.dropped_frames = guard.dropped_frames.saturating_add(1);
                    if let Some(buf) = evicted.data {
                        evicted_bufs.push(buf);
                    }
                } else {
                    break;
                }
            }
            guard.queued_bytes = guard.queued_bytes.saturating_add(frame_bytes);
            guard.items.push_back(frame);
            guard.enqueued_frames = guard.enqueued_frames.saturating_add(1);
            if guard.items.len() > guard.peak_depth {
                guard.peak_depth = guard.items.len();
            }
            self.not_empty.notify_one();
            true
        };
        for buf in evicted_bufs {
            self.recycle_buffer(buf);
        }
        ok
    }

    /// Waits up to `timeout` for queue space so the decoder applies natural OS pipe
    /// backpressure instead of racing ahead and dropping frames.
    ///
    /// Returns:
    /// - `Ok(true)` if the frame was enqueued.
    /// - `Ok(false)` if the queue is closed, frame exceeds `max_bytes`, or epoch is stale.
    /// - `Err(frame)` on timeout so the worker can service Pause/Seek/Stop commands cleanly.
    pub fn push_blocking_timeout(
        &self,
        frame: DecodedFrame,
        timeout: Duration,
    ) -> Result<bool, DecodedFrame> {
        if frame.seek_epoch < self.min_epoch.load(std::sync::atomic::Ordering::Acquire) {
            self.recycle_frame(frame);
            return Ok(false);
        }
        let frame_bytes = frame.byte_len;
        if frame_bytes > self.max_bytes {
            if let Ok(mut guard) = self.inner.lock() {
                guard.dropped_frames = guard.dropped_frames.saturating_add(1);
            }
            self.recycle_frame(frame);
            return Ok(false);
        }

        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => {
                self.recycle_frame(frame);
                return Ok(false);
            }
        };
        let (mut guard, wait_res) = match self.not_full.wait_timeout_while(guard, timeout, |g| {
            !g.closed
                && (g.items.len() >= self.max_frames
                    || g.queued_bytes.saturating_add(frame_bytes) > self.max_bytes)
        }) {
            Ok(pair) => pair,
            Err(_) => {
                self.recycle_frame(frame);
                return Ok(false);
            }
        };

        if guard.closed
            || frame.seek_epoch < self.min_epoch.load(std::sync::atomic::Ordering::Acquire)
        {
            drop(guard);
            self.recycle_frame(frame);
            return Ok(false);
        }

        if wait_res.timed_out()
            && (guard.items.len() >= self.max_frames
                || guard.queued_bytes.saturating_add(frame_bytes) > self.max_bytes)
        {
            return Err(frame);
        }

        guard.queued_bytes = guard.queued_bytes.saturating_add(frame_bytes);
        guard.items.push_back(frame);
        guard.enqueued_frames = guard.enqueued_frames.saturating_add(1);
        if guard.items.len() > guard.peak_depth {
            guard.peak_depth = guard.items.len();
        }
        self.not_empty.notify_one();
        Ok(true)
    }

    /// Peeks at the front frame's timing metadata without popping or cloning its pixel buffer.
    pub fn peek_front_meta(&self) -> Option<FrameTimingMeta> {
        let guard = self.inner.lock().ok()?;
        guard.items.front().map(DecodedFrame::timing_meta)
    }

    pub fn len(&self) -> usize {
        self.inner.lock().map(|g| g.items.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn try_pop(&self) -> Option<DecodedFrame> {
        let mut guard = self.inner.lock().ok()?;
        let frame = guard.items.pop_front()?;
        guard.queued_bytes = guard.queued_bytes.saturating_sub(frame.byte_len);
        self.not_full.notify_one();
        Some(frame)
    }

    pub fn pop_timeout(&self, timeout: Duration) -> Option<DecodedFrame> {
        let guard = self.inner.lock().ok()?;
        let (mut guard, _) = self
            .not_empty
            .wait_timeout_while(guard, timeout, |g| g.items.is_empty() && !g.closed)
            .ok()?;
        let frame = guard.items.pop_front()?;
        guard.queued_bytes = guard.queued_bytes.saturating_sub(frame.byte_len);
        self.not_full.notify_one();
        Some(frame)
    }

    /// Discards queued frames from stale seek epochs without touching newer frames.
    pub fn retain_epoch(&self, min_epoch: u64) -> usize {
        self.min_epoch
            .fetch_max(min_epoch, std::sync::atomic::Ordering::AcqRel);
        let mut recycled = Vec::new();
        let removed = {
            let mut guard = match self.inner.lock() {
                Ok(g) => g,
                Err(_) => return 0,
            };
            let before = guard.items.len();
            let mut next_bytes = 0usize;
            let mut kept = VecDeque::with_capacity(guard.items.len());
            while let Some(f) = guard.items.pop_front() {
                if f.seek_epoch >= min_epoch {
                    next_bytes = next_bytes.saturating_add(f.byte_len);
                    kept.push_back(f);
                } else if let Some(buf) = f.data {
                    recycled.push(buf);
                }
            }
            guard.items = kept;
            guard.queued_bytes = next_bytes;
            self.not_full.notify_all();
            before.saturating_sub(guard.items.len())
        };
        for buf in recycled {
            self.recycle_buffer(buf);
        }
        removed
    }

    pub fn clear(&self) {
        let mut recycled = Vec::new();
        if let Ok(mut guard) = self.inner.lock() {
            while let Some(f) = guard.items.pop_front() {
                if let Some(buf) = f.data {
                    recycled.push(buf);
                }
            }
            guard.queued_bytes = 0;
            self.not_full.notify_all();
        }
        for buf in recycled {
            self.recycle_buffer(buf);
        }
    }

    pub fn close(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.closed = true;
            guard.items.clear();
            guard.queued_bytes = 0;
            self.not_empty.notify_all();
            self.not_full.notify_all();
        }
        if let Ok(mut pool) = self.pool.lock() {
            pool.clear();
        }
    }

    pub fn metrics(&self) -> QueueMetrics {
        match self.inner.lock() {
            Ok(g) => QueueMetrics {
                depth: g.items.len(),
                peak_depth: g.peak_depth,
                queued_bytes: g.queued_bytes,
                enqueued_frames: g.enqueued_frames,
                dropped_frames: g.dropped_frames,
                closed: g.closed,
            },
            Err(_) => QueueMetrics {
                closed: true,
                ..QueueMetrics::default()
            },
        }
    }
}

/// Decision returned by `AvSyncClock` when evaluating a candidate video frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncAction {
    PresentNow,
    WaitMs(u64),
    DropLateFrame,
    HardResync,
}

/// Deterministic A/V presentation clock supporting pause, seek, speed, and loop wrap.
#[derive(Debug, Clone)]
pub struct AvSyncClock {
    position_ms: f64,
    speed: f64,
    playing: bool,
    seek_epoch: u64,
    late_drop_threshold_ms: f64,
    hard_resync_threshold_ms: f64,
    present_window_ms: f64,
}

impl Default for AvSyncClock {
    fn default() -> Self {
        Self {
            position_ms: 0.0,
            speed: 1.0,
            playing: false,
            seek_epoch: 0,
            late_drop_threshold_ms: 45.0,
            hard_resync_threshold_ms: 250.0,
            present_window_ms: 8.0,
        }
    }
}

impl AvSyncClock {
    pub fn set_playing(&mut self, playing: bool) {
        self.playing = playing;
    }

    pub fn is_playing(&self) -> bool {
        self.playing
    }

    pub fn set_speed(&mut self, speed: f64) {
        if speed.is_finite() {
            self.speed = speed.clamp(0.25, 4.0);
        }
    }

    pub fn speed(&self) -> f64 {
        self.speed
    }

    pub fn position_ms(&self) -> u64 {
        self.position_ms.max(0.0).round() as u64
    }

    pub fn seek_epoch(&self) -> u64 {
        self.seek_epoch
    }

    pub fn seek_to(&mut self, target_ms: u64) -> u64 {
        self.position_ms = target_ms as f64;
        self.seek_epoch = self.seek_epoch.saturating_add(1);
        self.seek_epoch
    }

    /// Advances the clock by `elapsed_ms` wall time (no-op while paused).
    /// Wraps cleanly when `loop_duration_ms` is provided.
    pub fn advance(&mut self, elapsed_ms: f64, loop_duration_ms: Option<u64>) {
        if !self.playing || !elapsed_ms.is_finite() || elapsed_ms <= 0.0 {
            return;
        }
        self.position_ms += elapsed_ms * self.speed;
        if let Some(dur) = loop_duration_ms {
            if dur > 0 && self.position_ms >= dur as f64 {
                self.position_ms %= dur as f64;
            }
        }
    }

    /// Compares a decoded frame PTS against the master playback clock.
    pub fn evaluate_frame(&self, pts_ms: u64, frame_epoch: u64) -> SyncAction {
        if frame_epoch < self.seek_epoch {
            return SyncAction::DropLateFrame;
        }
        let delta = pts_ms as f64 - self.position_ms;
        if delta < -self.hard_resync_threshold_ms {
            SyncAction::HardResync
        } else if delta < -self.late_drop_threshold_ms {
            SyncAction::DropLateFrame
        } else if delta > self.present_window_ms {
            let wall_wait = (delta / self.speed).ceil().max(1.0) as u64;
            SyncAction::WaitMs(wall_wait)
        } else {
            SyncAction::PresentNow
        }
    }
}

/// Decision returned by `PresentationClock` for the front candidate frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PacingDecision {
    /// Display this frame now.
    PresentNow,
    /// Frame is still in the future; hold the current GPU texture and wait up to `u64` ms.
    HoldUntilDue(u64),
    /// Frame is genuinely late (> 1.5 frame durations behind); drop it.
    DropLate,
    /// Frame belongs to an older seek epoch; discard immediately.
    DropStaleEpoch,
}

/// Result of one PTS-paced poll against `DecodedFrameQueue`.
pub struct FramePollOutcome {
    pub frame_to_upload: Option<DecodedFrame>,
    pub dropped_late: u64,
    pub dropped_stale: u64,
    pub wait_ms: u64,
}

/// True wall-clock presentation clock for the D3D11 output thread.
///
/// Tracks media position in `f64` microseconds so fractional frame rates
/// (`23.976`, `29.97`, `59.94` FPS) never accumulate rounding drift, even when
/// polled on 60Hz, 120Hz, or 144Hz monitors.
#[derive(Debug, Clone)]
pub struct PresentationClock {
    position_us: f64,
    speed: f64,
    playing: bool,
    seek_epoch: u64,
    anchored: bool,
    awaiting_new_epoch: bool,
    last_drift_ms: f64,
}

impl Default for PresentationClock {
    fn default() -> Self {
        Self {
            position_us: 0.0,
            speed: 1.0,
            playing: false,
            seek_epoch: 0,
            anchored: false,
            awaiting_new_epoch: false,
            last_drift_ms: 0.0,
        }
    }
}

impl PresentationClock {
    pub fn position_us(&self) -> f64 {
        self.position_us
    }

    pub fn position_ms(&self) -> f64 {
        self.position_us / 1000.0
    }

    pub fn seek_epoch(&self) -> u64 {
        self.seek_epoch
    }

    pub fn is_anchored(&self) -> bool {
        self.anchored
    }

    pub fn is_playing(&self) -> bool {
        self.playing
    }

    pub fn speed(&self) -> f64 {
        self.speed
    }

    pub fn last_drift_ms(&self) -> f64 {
        self.last_drift_ms
    }

    pub fn set_playing(&mut self, playing: bool) {
        self.playing = playing;
    }

    pub fn set_speed(&mut self, speed: f64) {
        if speed.is_finite() {
            self.speed = speed.clamp(0.25, 4.0);
        }
    }

    /// Anchors the clock directly to a specific epoch and frame PTS (first frame of open/seek/loop).
    pub fn anchor_to(&mut self, seek_epoch: u64, pts_us: u64) {
        self.seek_epoch = seek_epoch;
        self.position_us = pts_us as f64;
        self.anchored = true;
        self.awaiting_new_epoch = false;
        self.last_drift_ms = 0.0;
    }

    /// Marks the clock as waiting for the first frame of a new open/seek operation.
    pub fn reset_for_seek(&mut self, target_position_ms: u64) {
        self.position_us = (target_position_ms as f64) * 1000.0;
        self.anchored = false;
        self.awaiting_new_epoch = true;
        self.last_drift_ms = 0.0;
    }

    /// Advances the presentation clock by `elapsed_wall_us` microseconds when playing and anchored.
    pub fn advance_wall_us(&mut self, elapsed_wall_us: f64) {
        if !self.playing || !self.anchored || !elapsed_wall_us.is_finite() || elapsed_wall_us <= 0.0
        {
            return;
        }
        self.position_us += elapsed_wall_us * self.speed;
    }

    /// Gently aligns with an external master clock (e.g. WebView2 audio playback) without
    /// hard-seeking on small jitter. Computes real `last_drift_ms`.
    pub fn sync_external_clock(&mut self, master_position_ms: u64, playing: bool, speed: f64) {
        self.playing = playing;
        self.set_speed(speed);
        if !self.anchored {
            self.position_us = (master_position_ms as f64) * 1000.0;
            return;
        }
        let drift_ms = master_position_ms as f64 - self.position_ms();
        self.last_drift_ms = drift_ms;
        // Apply gentle slew only for small/moderate drift so video tracks audio smoothly
        // without frame skipping or FFmpeg respawning.
        if playing && drift_ms.abs() > 25.0 && drift_ms.abs() <= 400.0 {
            let nudge_ms = (drift_ms * 0.25).clamp(-12.0, 12.0);
            self.position_us = (self.position_us + nudge_ms * 1000.0).max(0.0);
        }
    }

    /// Evaluates a candidate frame's microsecond PTS without popping it from the queue.
    pub fn evaluate_frame_us(
        &self,
        pts_us: u64,
        duration_us: u64,
        frame_epoch: u64,
    ) -> PacingDecision {
        if frame_epoch < self.seek_epoch {
            return PacingDecision::DropStaleEpoch;
        }
        if !self.anchored || frame_epoch > self.seek_epoch {
            return PacingDecision::PresentNow;
        }
        if !self.playing {
            return PacingDecision::HoldUntilDue(16);
        }

        let delta_us = pts_us as f64 - self.position_us;
        // Late threshold: strictly > 1.5 frame durations behind current presentation clock.
        let late_threshold_us = (duration_us as f64 * 1.5).max(16_667.0);

        if delta_us > 1_000.0 {
            let wall_ms = ((delta_us / 1000.0) / self.speed).ceil().clamp(1.0, 16.0) as u64;
            PacingDecision::HoldUntilDue(wall_ms)
        } else if delta_us < -late_threshold_us {
            PacingDecision::DropLate
        } else {
            PacingDecision::PresentNow
        }
    }
}

/// Selects at most one frame to present based on `PresentationClock` PTS pacing.
///
/// - Peeks metadata before popping so future frames are NEVER discarded prematurely.
/// - Recycles stale and dropped-late frame buffers immediately back into `queue`.
/// - Keeps the final queued frame if decoding barely keeps up, preventing stalls.
pub fn poll_next_frame_paced(
    queue: &DecodedFrameQueue,
    clock: &mut PresentationClock,
) -> FramePollOutcome {
    let mut outcome = FramePollOutcome {
        frame_to_upload: None,
        dropped_late: 0,
        dropped_stale: 0,
        wait_ms: if clock.is_playing() { 4 } else { 16 },
    };

    loop {
        let Some(meta) = queue.peek_front_meta() else {
            break;
        };

        // Ignore stale frames from earlier seek epochs immediately.
        if meta.seek_epoch < clock.seek_epoch() {
            if let Some(stale) = queue.try_pop() {
                queue.recycle_frame(stale);
                outcome.dropped_stale = outcome.dropped_stale.saturating_add(1);
                continue;
            }
            break;
        }

        // If we are waiting for a new seek/open epoch, skip frames still carrying the old epoch.
        if clock.awaiting_new_epoch && meta.seek_epoch == clock.seek_epoch() {
            // Re-anchor only if this frame actually matches the seek destination; otherwise wait
            // briefly for the restarted FFmpeg pipe to deliver the new epoch frame.
            if (meta.pts_us as f64 - clock.position_us()).abs() > 500_000.0 {
                if let Some(stale) = queue.try_pop() {
                    queue.recycle_frame(stale);
                    outcome.dropped_stale = outcome.dropped_stale.saturating_add(1);
                    continue;
                }
                break;
            }
        }

        // New epoch (open / seek / loop wrap) or first frame: anchor clock and show immediately.
        if !clock.is_anchored() || meta.seek_epoch > clock.seek_epoch() {
            if let Some(frame) = queue.try_pop() {
                clock.anchor_to(frame.seek_epoch, frame.pts_us);
                outcome.frame_to_upload = Some(frame);
                outcome.wait_ms = 0;
            }
            break;
        }

        match clock.evaluate_frame_us(meta.pts_us, meta.duration_us, meta.seek_epoch) {
            PacingDecision::HoldUntilDue(wait_ms) => {
                outcome.wait_ms = wait_ms;
                break;
            }
            PacingDecision::DropStaleEpoch => {
                if let Some(stale) = queue.try_pop() {
                    queue.recycle_frame(stale);
                    outcome.dropped_stale = outcome.dropped_stale.saturating_add(1);
                    continue;
                }
                break;
            }
            PacingDecision::DropLate => {
                // Only drop a late frame when a newer frame is already queued behind it.
                if queue.len() > 1 {
                    if let Some(late) = queue.try_pop() {
                        queue.recycle_frame(late);
                        outcome.dropped_late = outcome.dropped_late.saturating_add(1);
                        continue;
                    }
                    break;
                }
                if let Some(frame) = queue.try_pop() {
                    clock.last_drift_ms = clock.position_ms() - (frame.pts_us as f64 / 1000.0);
                    outcome.frame_to_upload = Some(frame);
                    outcome.wait_ms = 0;
                }
                break;
            }
            PacingDecision::PresentNow => {
                if let Some(frame) = queue.try_pop() {
                    clock.last_drift_ms = clock.position_ms() - (frame.pts_us as f64 / 1000.0);
                    outcome.frame_to_upload = Some(frame);
                    outcome.wait_ms = 0;
                }
                break;
            }
        }
    }

    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixel_format_byte_sizes_are_exact() {
        assert_eq!(PixelFormat::Nv12.expected_byte_len(1920, 1080), Some(3_110_400));
        assert_eq!(PixelFormat::P010.expected_byte_len(1920, 1080), Some(6_220_800));
        assert_eq!(PixelFormat::Yuv420p.expected_byte_len(1280, 720), Some(1_382_400));
        assert_eq!(PixelFormat::Bgra8.expected_byte_len(1920, 1080), Some(8_294_400));
        assert_eq!(PixelFormat::Rgba8.expected_byte_len(640, 360), Some(921_600));
        assert_eq!(PixelFormat::HapBc1.expected_byte_len(1920, 1080), Some(480 * 270 * 8));
        assert_eq!(PixelFormat::HapBc3.expected_byte_len(1920, 1080), Some(480 * 270 * 16));
        assert_eq!(PixelFormat::HapYcocg.expected_byte_len(1920, 1080), Some(480 * 270 * 16));
        assert!(PixelFormat::HapBc1.is_block_compressed());
        assert!(!PixelFormat::Bgra8.is_block_compressed());
    }

    #[test]
    fn frame_queue_enforces_frame_and_byte_limits() {
        let q = DecodedFrameQueue::new(3, 20);
        assert!(q.push(DecodedFrame::cpu_frame(0, 16, 2, 2, PixelFormat::Rgba8, 0, vec![1; 10])));
        assert!(q.push(DecodedFrame::cpu_frame(16, 16, 2, 2, PixelFormat::Rgba8, 0, vec![2; 10])));
        // Pushing a 3rd 10-byte frame evicts frame 0 because max_bytes is 20
        assert!(q.push(DecodedFrame::cpu_frame(32, 16, 2, 2, PixelFormat::Rgba8, 0, vec![3; 10])));

        let m = q.metrics();
        assert_eq!(m.depth, 2);
        assert_eq!(m.queued_bytes, 20);
        assert_eq!(m.dropped_frames, 1);

        let f1 = q.try_pop().unwrap();
        let f2 = q.try_pop().unwrap();
        assert_eq!(f1.pts_ms, 16);
        assert_eq!(f2.pts_ms, 32);
        assert_eq!(q.metrics().queued_bytes, 0);
    }

    #[test]
    fn frame_queue_rejects_oversized_frame_and_retains_epoch() {
        let q = DecodedFrameQueue::new(4, 100);
        assert!(!q.push(DecodedFrame::cpu_frame(0, 16, 2, 2, PixelFormat::Rgba8, 0, vec![0; 101])));
        assert_eq!(q.metrics().dropped_frames, 1);

        assert!(q.push(DecodedFrame::gpu_surface_ref(10, 16, 1920, 1080, PixelFormat::Nv12, 1)));
        assert!(q.push(DecodedFrame::gpu_surface_ref(20, 16, 1920, 1080, PixelFormat::Nv12, 2)));
        assert_eq!(q.retain_epoch(2), 1);
        assert_eq!(q.try_pop().unwrap().seek_epoch, 2);
    }

    #[test]
    fn buffer_pool_reuses_frame_allocation_without_reallocating() {
        let q = DecodedFrameQueue::new(4, 1024);
        let first = q.take_buffer(64);
        let first_ptr = first.as_ptr();
        let frame = DecodedFrame::cpu_frame_us(0, 16_667, 4, 4, PixelFormat::Rgba8, 0, first);
        q.recycle_frame(frame);
        let reused = q.take_buffer(64);
        assert_eq!(reused.as_ptr(), first_ptr);
    }

    #[test]
    fn push_blocking_timeout_applies_backpressure_when_full() {
        let q = DecodedFrameQueue::new(2, 100);
        assert_eq!(
            q.push_blocking_timeout(
                DecodedFrame::cpu_frame_us(0, 33_333, 2, 2, PixelFormat::Nv12, 0, vec![1; 16]),
                Duration::from_millis(10)
            )
            .ok(),
            Some(true)
        );
        assert_eq!(
            q.push_blocking_timeout(
                DecodedFrame::cpu_frame_us(33_333, 33_333, 2, 2, PixelFormat::Nv12, 0, vec![2; 16]),
                Duration::from_millis(10)
            )
            .ok(),
            Some(true)
        );
        let third = DecodedFrame::cpu_frame_us(66_666, 33_333, 2, 2, PixelFormat::Nv12, 0, vec![3; 16]);
        let res = q.push_blocking_timeout(third, Duration::from_millis(12));
        assert!(res.is_err(), "full queue should time out instead of dropping");
        assert_eq!(q.metrics().depth, 2);
    }

    #[test]
    fn pts_pacing_matches_real_time_for_fractional_and_standard_fps_at_144hz() {
        for fps in [23.976_f64, 29.97_f64, 30.0_f64, 60.0_f64] {
            let dur_us = 1_000_000.0 / fps;
            let q = DecodedFrameQueue::new(200, 1024 * 1024);
            let mut next_pts = 0.0_f64;
            for _ in 0..((fps * 2.0).round() as usize) {
                q.push(DecodedFrame::cpu_frame_us(
                    next_pts.round() as u64,
                    dur_us.round() as u64,
                    4,
                    4,
                    PixelFormat::Nv12,
                    1,
                    vec![0; 4],
                ));
                next_pts += dur_us;
            }

            let mut clock = PresentationClock::default();
            clock.set_playing(true);
            clock.set_speed(1.0);

            // Poll at 144Hz for exactly 1.000 second of simulated wall time.
            let poll_step_us = 1_000_000.0 / 144.0;
            let mut presented = 0usize;
            let mut dropped_late = 0u64;
            for tick in 0..144 {
                if tick > 0 {
                    clock.advance_wall_us(poll_step_us);
                }
                let out = poll_next_frame_paced(&q, &mut clock);
                if out.frame_to_upload.is_some() {
                    presented += 1;
                }
                dropped_late += out.dropped_late;
            }

            assert_eq!(dropped_late, 0, "no frames should be dropped at {} fps", fps);
            let expected = fps.round() as isize;
            assert!(
                (presented as isize - expected).abs() <= 1,
                "at {} fps over 1s (144Hz poll), presented {} frames (expected ~{})",
                fps,
                presented,
                expected
            );
        }
    }

    #[test]
    fn pts_pacing_scales_accurately_with_speed_multiplier() {
        for speed in [0.5_f64, 1.0_f64, 1.5_f64, 2.0_f64] {
            let fps = 30.0_f64;
            let dur_us = 1_000_000.0 / fps;
            let q = DecodedFrameQueue::new(200, 1024 * 1024);
            for i in 0..120 {
                q.push(DecodedFrame::cpu_frame_us(
                    (i as f64 * dur_us).round() as u64,
                    dur_us.round() as u64,
                    4,
                    4,
                    PixelFormat::Nv12,
                    1,
                    vec![0; 4],
                ));
            }
            let mut clock = PresentationClock::default();
            clock.set_playing(true);
            clock.set_speed(speed);

            // Simulate 1.0 second at 60Hz polling
            let step_us = 1_000_000.0 / 60.0;
            let mut presented = 0usize;
            for tick in 0..60 {
                if tick > 0 {
                    clock.advance_wall_us(step_us);
                }
                let out = poll_next_frame_paced(&q, &mut clock);
                if out.frame_to_upload.is_some() {
                    presented += 1;
                }
            }
            let expected = (fps * speed).round() as isize;
            assert!(
                (presented as isize - expected).abs() <= 2,
                "at speed {}x over 1s, presented {} (expected ~{})",
                speed,
                presented,
                expected
            );
        }
    }

    #[test]
    fn late_frames_drop_cleanly_and_seek_epoch_flushes_old_frames() {
        let q = DecodedFrameQueue::new(8, 1024);
        let dur_us = 33_333_u64;
        for i in 0..5 {
            q.push(DecodedFrame::cpu_frame_us(
                i * dur_us,
                dur_us,
                4,
                4,
                PixelFormat::Nv12,
                1,
                vec![i as u8; 4],
            ));
        }

        let mut clock = PresentationClock::default();
        clock.set_playing(true);
        // Anchor on frame 0
        let first = poll_next_frame_paced(&q, &mut clock);
        assert_eq!(first.frame_to_upload.unwrap().pts_us, 0);

        // Stall wall clock by 120ms: frames 1 (33ms) and 2 (66ms) are > 1.5*33.33ms late; frame 3 (100ms) is presented.
        clock.advance_wall_us(120_000.0);
        let after_stall = poll_next_frame_paced(&q, &mut clock);
        assert_eq!(after_stall.dropped_late, 2);
        assert_eq!(after_stall.frame_to_upload.unwrap().pts_us, 3 * dur_us);

        // Push a seek frame with epoch 2; stale epoch 1 frame 4 must be discarded.
        q.push(DecodedFrame::cpu_frame_us(
            15_000_000,
            dur_us,
            4,
            4,
            PixelFormat::Nv12,
            2,
            vec![99; 4],
        ));
        clock.reset_for_seek(15_000);
        let after_seek = poll_next_frame_paced(&q, &mut clock);
        assert_eq!(after_seek.dropped_stale, 1);
        assert_eq!(after_seek.frame_to_upload.unwrap().pts_us, 15_000_000);
        assert_eq!(clock.seek_epoch(), 2);
        assert!((clock.position_ms() - 15_000.0).abs() < 1.0);
    }

    #[test]
    fn av_sync_clock_handles_pause_speed_seek_loop_and_drift() {
        let mut clock = AvSyncClock::default();
        clock.advance(500.0, None);
        assert_eq!(clock.position_ms(), 0);

        clock.set_playing(true);
        clock.set_speed(2.0);
        clock.advance(100.0, None);
        assert_eq!(clock.position_ms(), 200);

        assert_eq!(clock.evaluate_frame(200, 0), SyncAction::PresentNow);
        assert_eq!(clock.evaluate_frame(260, 0), SyncAction::WaitMs(30));
        assert_eq!(clock.evaluate_frame(120, 0), SyncAction::DropLateFrame);

        let epoch = clock.seek_to(1000);
        assert_eq!(epoch, 1);
        assert_eq!(clock.evaluate_frame(1000, 0), SyncAction::DropLateFrame);
        assert_eq!(clock.evaluate_frame(600, epoch), SyncAction::HardResync);

        clock.set_speed(1.0);
        clock.advance(250.0, Some(1200));
        assert_eq!(clock.position_ms(), 50);
    }

    #[test]
    fn bounded_frame_queue_tracks_exact_bytes_on_eviction_and_pop() {
        let q: BoundedFrameQueue<u32> = BoundedFrameQueue::new(3, 100);
        assert!(q.push_drop_oldest(1, 40));
        assert!(q.push_drop_oldest(2, 40));
        assert_eq!(q.metrics().queued_bytes, 80);

        // Exceeds max_bytes (80 + 40 > 100): evicts item 1 (40 bytes) before pushing item 3.
        assert!(q.push_drop_oldest(3, 40));
        let m = q.metrics();
        assert_eq!(m.depth, 2);
        assert_eq!(m.queued_bytes, 80);
        assert_eq!(m.dropped_frames, 1);

        assert_eq!(q.try_pop(), Some(2));
        assert_eq!(q.metrics().queued_bytes, 40);
        assert_eq!(q.pop_timeout(Duration::from_millis(5)), Some(3));
        assert_eq!(q.metrics().queued_bytes, 0);
        assert_eq!(q.metrics().depth, 0);
    }
}
