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
    #[serde(default)]
    pub offset_x: f32,
    #[serde(default)]
    pub offset_y: f32,
    #[serde(default = "default_unit_scale")]
    pub scale_x: f32,
    #[serde(default = "default_unit_scale")]
    pub scale_y: f32,
    #[serde(default)]
    pub rotation_deg: f32,
    #[serde(default = "default_hundred")]
    pub brightness: f32,
    #[serde(default = "default_hundred")]
    pub contrast: f32,
    #[serde(default = "default_hundred")]
    pub saturation: f32,
    #[serde(default)]
    pub hue_shift_deg: f32,
    #[serde(default)]
    pub vignette: f32,
    #[serde(default)]
    pub rgb_split: f32,
    #[serde(default)]
    pub invert: bool,
    #[serde(default)]
    pub mirror_x: bool,
    #[serde(default)]
    pub position_ms: u64,
    #[serde(default = "default_unit_scale")]
    pub speed: f32,
}

impl Default for NativeLayerState {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            media_type: "video".to_string(),
            path: String::new(),
            z_index: 0,
            enabled: true,
            playing: false,
            opacity: 100.0,
            fade_factor: 1.0,
            blend_mode: "normal".to_string(),
            volume: 100.0,
            mute: false,
            loop_enabled: false,
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            brightness: 100.0,
            contrast: 100.0,
            saturation: 100.0,
            hue_shift_deg: 0.0,
            vignette: 0.0,
            rgb_split: 0.0,
            invert: false,
            mirror_x: false,
            position_ms: 0,
            speed: 1.0,
        }
    }
}

fn default_fade_factor() -> f32 {
    1.0
}

fn default_unit_scale() -> f32 {
    1.0
}

fn default_hundred() -> f32 {
    100.0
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
            layer.offset_x = clamp_finite(layer.offset_x, -100.0, 100.0, 0.0);
            layer.offset_y = clamp_finite(layer.offset_y, -100.0, 100.0, 0.0);
            layer.scale_x = clamp_finite(layer.scale_x, 0.1, 4.0, 1.0);
            layer.scale_y = clamp_finite(layer.scale_y, 0.1, 4.0, 1.0);
            layer.rotation_deg = clamp_finite(layer.rotation_deg, -360.0, 360.0, 0.0);
            layer.brightness = clamp_finite(layer.brightness, 0.0, 200.0, 100.0);
            layer.contrast = clamp_finite(layer.contrast, 0.0, 200.0, 100.0);
            layer.saturation = clamp_finite(layer.saturation, 0.0, 200.0, 100.0);
            layer.hue_shift_deg = clamp_finite(layer.hue_shift_deg, -360.0, 360.0, 0.0);
            layer.vignette = clamp_finite(layer.vignette, 0.0, 100.0, 0.0);
            layer.rgb_split = clamp_finite(layer.rgb_split, 0.0, 100.0, 0.0);
            layer.speed = clamp_finite(layer.speed, 0.25, 4.0, 1.0);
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
                offset_x: 250.0,
                offset_y: -150.0,
                scale_x: 10.0,
                scale_y: 0.01,
                rotation_deg: 720.0,
                brightness: 500.0,
                contrast: -10.0,
                saturation: 300.0,
                hue_shift_deg: 900.0,
                vignette: 120.0,
                rgb_split: -5.0,
                invert: false,
                mirror_x: false,
                position_ms: 0,
                speed: 1.0,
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
        assert_eq!(snap.layers[0].offset_x, 100.0);
        assert_eq!(snap.layers[0].offset_y, -100.0);
        assert_eq!(snap.layers[0].scale_x, 4.0);
        assert_eq!(snap.layers[0].scale_y, 0.1);
        assert_eq!(snap.layers[0].rotation_deg, 360.0);
        assert_eq!(snap.layers[0].brightness, 200.0);
        assert_eq!(snap.layers[0].contrast, 0.0);
        assert_eq!(snap.layers[0].saturation, 200.0);
        assert_eq!(snap.layers[0].hue_shift_deg, 360.0);
        assert_eq!(snap.layers[0].vignette, 100.0);
        assert_eq!(snap.layers[0].rgb_split, 0.0);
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
                offset_x: f32::NAN,
                offset_y: f32::INFINITY,
                scale_x: f32::NAN,
                scale_y: f32::NEG_INFINITY,
                rotation_deg: f32::NAN,
                brightness: f32::NAN,
                contrast: f32::INFINITY,
                saturation: f32::NEG_INFINITY,
                hue_shift_deg: f32::NAN,
                vignette: f32::INFINITY,
                rgb_split: f32::NAN,
                ..NativeLayerState::default()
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
        assert_eq!(snap.layers[0].offset_x, 0.0);
        assert_eq!(snap.layers[0].offset_y, 0.0);
        assert_eq!(snap.layers[0].scale_x, 1.0);
        assert_eq!(snap.layers[0].scale_y, 1.0);
        assert_eq!(snap.layers[0].rotation_deg, 0.0);
        assert_eq!(snap.layers[0].brightness, 100.0);
        assert_eq!(snap.layers[0].contrast, 100.0);
        assert_eq!(snap.layers[0].saturation, 100.0);
        assert_eq!(snap.layers[0].hue_shift_deg, 0.0);
        assert_eq!(snap.layers[0].vignette, 0.0);
        assert_eq!(snap.layers[0].rgb_split, 0.0);
    }

    #[test]
    fn deserializes_legacy_layer_state_with_noop_defaults() {
        let legacy_json = r#"{
            "id": "legacy-1",
            "name": "Legacy",
            "media_type": "video",
            "path": "C:\\media\\clip.mp4",
            "z_index": 0,
            "enabled": true,
            "playing": true,
            "opacity": 80.0,
            "volume": 100.0,
            "mute": false,
            "loop_enabled": true
        }"#;
        let layer: NativeLayerState = serde_json::from_str(legacy_json).expect("legacy parse");
        assert_eq!(layer.fade_factor, 1.0);
        assert_eq!(layer.blend_mode, "normal");
        assert_eq!(layer.offset_x, 0.0);
        assert_eq!(layer.offset_y, 0.0);
        assert_eq!(layer.scale_x, 1.0);
        assert_eq!(layer.scale_y, 1.0);
        assert_eq!(layer.rotation_deg, 0.0);
        assert_eq!(layer.brightness, 100.0);
        assert_eq!(layer.contrast, 100.0);
        assert_eq!(layer.saturation, 100.0);
        assert_eq!(layer.hue_shift_deg, 0.0);
        assert_eq!(layer.vignette, 0.0);
        assert_eq!(layer.rgb_split, 0.0);
        assert!(!layer.invert);
        assert!(!layer.mirror_x);
        assert_eq!(layer.position_ms, 0);
        assert_eq!(layer.speed, 1.0);
    }
}
