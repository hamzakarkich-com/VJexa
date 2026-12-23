use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeLayerState {
    pub id: String,
    pub name: String,
    pub media_type: String,
    pub path: String,
    pub z_index: i32,
    pub enabled: bool,
    pub playing: bool,
    pub opacity: f32,
    #[serde(default = "default_fade_factor")]
    pub fade_factor: f32,
    #[serde(default = "default_blend_mode")]
    pub blend_mode: String,
    pub volume: f32,
    pub mute: bool,
    pub loop_enabled: bool,
}

fn default_fade_factor() -> f32 {
    1.0
}

fn default_blend_mode() -> String {
    "normal".to_string()
}

fn default_master_volume() -> f32 {
    100.0
}

fn default_fit_mode() -> String {
    "contain".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineSnapshot {
    pub layers: Vec<NativeLayerState>,
    pub blackout: bool,
    pub master_opacity: f32,
    #[serde(default = "default_master_volume")]
    pub master_volume: f32,
    pub master_mute: bool,
    pub output_width: u32,
    pub output_height: u32,
    #[serde(default = "default_fit_mode")]
    pub fit_mode: String,
}

impl Default for EngineSnapshot {
    fn default() -> Self {
        Self {
            layers: Vec::new(),
            blackout: false,
            master_opacity: 100.0,
            master_volume: 100.0,
            master_mute: false,
            output_width: 1920,
            output_height: 1080,
            fit_mode: "contain".to_string(),
        }
    }
}

fn clamp_finite(value: f32, min: f32, max: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback.clamp(min, max)
    }
}

impl EngineSnapshot {
    /// Returns a sanitized copy with clamped numeric ranges and validated mode strings.
    pub fn sanitized(mut self) -> Self {
        self.master_opacity = clamp_finite(self.master_opacity, 0.0, 100.0, 100.0);
        self.master_volume = clamp_finite(self.master_volume, 0.0, 100.0, 100.0);
        self.output_width = self.output_width.clamp(320, 7680);
        self.output_height = self.output_height.clamp(180, 4320);
        if self.fit_mode != "cover" {
            self.fit_mode = "contain".to_string();
        }
        for layer in &mut self.layers {
            layer.opacity = clamp_finite(layer.opacity, 0.0, 100.0, 100.0);
            layer.volume = clamp_finite(layer.volume, 0.0, 100.0, 100.0);
            layer.fade_factor = clamp_finite(layer.fade_factor, 0.0, 1.0, 1.0);
            if !matches!(
                layer.blend_mode.as_str(),
                "normal" | "screen" | "add" | "multiply"
            ) {
                layer.blend_mode = "normal".to_string();
            }
        }
        self
    }
}

pub struct PlaybackState(pub Mutex<EngineSnapshot>);

impl PlaybackState {
    pub fn new() -> Self {
        Self(Mutex::new(EngineSnapshot::default()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_snapshot_has_expected_values() {
        let snap = EngineSnapshot::default();
        assert!(!snap.blackout);
        assert_eq!(snap.master_opacity, 100.0);
        assert_eq!(snap.master_volume, 100.0);
        assert!(!snap.master_mute);
        assert_eq!(snap.output_width, 1920);
        assert_eq!(snap.output_height, 1080);
        assert_eq!(snap.fit_mode, "contain");
    }

    #[test]
    fn sanitized_clamps_ranges_and_modes() {
        let snap = EngineSnapshot {
            layers: vec![NativeLayerState {
                id: "l1".into(),
                name: "Test".into(),
                media_type: "video".into(),
                path: "clip.mp4".into(),
                z_index: 1,
                enabled: true,
                playing: true,
                opacity: 150.0,
                fade_factor: -0.5,
                blend_mode: "invalid".into(),
                volume: 220.0,
                mute: false,
                loop_enabled: true,
            }],
            blackout: false,
            master_opacity: -20.0,
            master_volume: 500.0,
            master_mute: false,
            output_width: 10,
            output_height: 99999,
            fit_mode: "stretch".into(),
        }
        .sanitized();

        assert_eq!(snap.master_opacity, 0.0);
        assert_eq!(snap.master_volume, 100.0);
        assert_eq!(snap.output_width, 320);
        assert_eq!(snap.output_height, 4320);
        assert_eq!(snap.fit_mode, "contain");
        assert_eq!(snap.layers[0].opacity, 100.0);
        assert_eq!(snap.layers[0].volume, 100.0);
        assert_eq!(snap.layers[0].fade_factor, 0.0);
        assert_eq!(snap.layers[0].blend_mode, "normal");
    }

    #[test]
    fn sanitized_replaces_non_finite_floats() {
        let snap = EngineSnapshot {
            layers: vec![NativeLayerState {
                id: "l1".into(),
                name: "NaN".into(),
                media_type: "video".into(),
                path: "clip.mp4".into(),
                z_index: 0,
                enabled: true,
                playing: true,
                opacity: f32::NAN,
                fade_factor: f32::INFINITY,
                blend_mode: "screen".into(),
                volume: f32::NEG_INFINITY,
                mute: false,
                loop_enabled: false,
            }],
            blackout: false,
            master_opacity: f32::NAN,
            master_volume: f32::INFINITY,
            master_mute: false,
            output_width: 1920,
            output_height: 1080,
            fit_mode: "cover".into(),
        }
        .sanitized();

        assert_eq!(snap.master_opacity, 100.0);
        assert_eq!(snap.master_volume, 100.0);
        assert_eq!(snap.layers[0].opacity, 100.0);
        assert_eq!(snap.layers[0].volume, 100.0);
        assert_eq!(snap.layers[0].fade_factor, 1.0);
    }
}
