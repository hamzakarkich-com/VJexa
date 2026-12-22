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
    pub volume: f32,
    pub mute: bool,
    pub loop_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct EngineSnapshot {
    pub layers: Vec<NativeLayerState>,
    pub blackout: bool,
    pub master_opacity: f32,
    pub master_mute: bool,
    pub output_width: u32,
    pub output_height: u32,
}

pub struct PlaybackState(pub Mutex<EngineSnapshot>);

impl PlaybackState {
    pub fn new() -> Self {
        Self(Mutex::new(EngineSnapshot {
            layers: Vec::new(),
            blackout: false,
            master_opacity: 100.0,
            master_mute: false,
            output_width: 1920,
            output_height: 1080,
        }))
    }
}
