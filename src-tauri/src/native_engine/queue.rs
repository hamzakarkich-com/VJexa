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
    /// Planar 4:2:0 software decoder output.
    Yuv420p,
    /// Packed 32-bit BGRA (DXGI_FORMAT_B8G8R8A8_UNORM).
    Bgra8,
    /// Packed 32-bit RGBA.
    Rgba8,
}

impl PixelFormat {
    /// Estimates tight byte size for a frame of the given dimensions.
    pub fn expected_byte_len(self, width: u32, height: u32) -> Option<usize> {
        let pixels = (width as u64).checked_mul(height as u64)?;
        let bytes = match self {
            Self::Nv12 | Self::Yuv420p => {
                // 12 bits per pixel (Y plane + half-res UV planes), rounded up.
                pixels.checked_mul(3)?.checked_add(1)? / 2
            }
            Self::Bgra8 | Self::Rgba8 => pixels.checked_mul(4)?,
        };
        usize::try_from(bytes).ok()
    }
}

/// Decoded video frame with presentation timestamp and epoch tag for seeks.
#[derive(Debug, Clone)]
pub struct DecodedFrame {
    pub pts_ms: u64,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub seek_epoch: u64,
    pub hardware_surface: bool,
    pub byte_len: usize,
    pub data: Option<Vec<u8>>,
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
        let byte_len = data.len();
        Self {
            pts_ms,
            duration_ms,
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
            width,
            height,
            format,
            seek_epoch,
            hardware_surface: true,
            byte_len: 0,
            data: None,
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

/// Thread-safe bounded FIFO queue with frame-count and byte-budget caps.
#[derive(Debug)]
pub struct BoundedFrameQueue<T> {
    max_frames: usize,
    max_bytes: usize,
    inner: Mutex<QueueInner<T>>,
    not_empty: Condvar,
    not_full: Condvar,
}

impl<T> BoundedFrameQueue<T> {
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
            if let Some(evicted) = guard.items.pop_front() {
                let evicted_bytes = Self::tracked_drop_bytes(&evicted, guard.queued_bytes);
                guard.queued_bytes = guard.queued_bytes.saturating_sub(evicted_bytes);
                guard.dropped_frames = guard.dropped_frames.saturating_add(1);
            } else {
                break;
            }
        }
        guard.items.push_back(item);
        guard.queued_bytes = guard.queued_bytes.saturating_add(item_bytes);
        guard.enqueued_frames = guard.enqueued_frames.saturating_add(1);
        if guard.items.len() > guard.peak_depth {
            guard.peak_depth = guard.items.len();
        }
        self.not_empty.notify_one();
        true
    }

    fn tracked_drop_bytes(_item: &T, _current: usize) -> usize {
        // Callers using exact byte accounting should prefer `FrameQueue`.
        0
    }

    /// Pops the oldest item without blocking.
    pub fn try_pop(&self) -> Option<T> {
        let mut guard = self.inner.lock().ok()?;
        let item = guard.items.pop_front()?;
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
        let item = guard.items.pop_front()?;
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

/// Exact byte-tracked FIFO queue specialized for `DecodedFrame`.
#[derive(Debug)]
pub struct DecodedFrameQueue {
    max_frames: usize,
    max_bytes: usize,
    inner: Mutex<QueueInner<DecodedFrame>>,
    not_empty: Condvar,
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
        }
    }

    /// Pushes a decoded frame, evicting the oldest frame when caps are reached.
    pub fn push(&self, frame: DecodedFrame) -> bool {
        let frame_bytes = frame.byte_len;
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return false,
        };
        if guard.closed {
            return false;
        }
        if frame_bytes > self.max_bytes {
            guard.dropped_frames = guard.dropped_frames.saturating_add(1);
            return false;
        }
        while guard.items.len() >= self.max_frames
            || guard.queued_bytes.saturating_add(frame_bytes) > self.max_bytes
        {
            if let Some(evicted) = guard.items.pop_front() {
                guard.queued_bytes = guard.queued_bytes.saturating_sub(evicted.byte_len);
                guard.dropped_frames = guard.dropped_frames.saturating_add(1);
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
    }

    pub fn try_pop(&self) -> Option<DecodedFrame> {
        let mut guard = self.inner.lock().ok()?;
        let frame = guard.items.pop_front()?;
        guard.queued_bytes = guard.queued_bytes.saturating_sub(frame.byte_len);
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
        Some(frame)
    }

    /// Discards queued frames from stale seek epochs without touching newer frames.
    pub fn retain_epoch(&self, min_epoch: u64) -> usize {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return 0,
        };
        let before = guard.items.len();
        let mut next_bytes = 0usize;
        guard.items.retain(|f| {
            let keep = f.seek_epoch >= min_epoch;
            if keep {
                next_bytes = next_bytes.saturating_add(f.byte_len);
            }
            keep
        });
        guard.queued_bytes = next_bytes;
        before.saturating_sub(guard.items.len())
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.items.clear();
            guard.queued_bytes = 0;
        }
    }

    pub fn close(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.closed = true;
            guard.items.clear();
            guard.queued_bytes = 0;
            self.not_empty.notify_all();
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixel_format_byte_sizes_are_exact() {
        assert_eq!(PixelFormat::Nv12.expected_byte_len(1920, 1080), Some(3_110_400));
        assert_eq!(PixelFormat::Yuv420p.expected_byte_len(1280, 720), Some(1_382_400));
        assert_eq!(PixelFormat::Bgra8.expected_byte_len(1920, 1080), Some(8_294_400));
        assert_eq!(PixelFormat::Rgba8.expected_byte_len(640, 360), Some(921_600));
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
}
