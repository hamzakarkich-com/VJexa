//! Native Windows WebView2 `PermissionRequested` interception for Camera, Microphone,
//! MIDI controllers, and all other browser permission prompts.
//!
//! Replaces WebView2's white `http://tauri.localhost wants to...` popup with VJexa's
//! own dark `PermissionDialog` and persisted `preferences.json` policy.
//!
//! Uses `webview2-com = "0.39"` + `windows-core = "0.62"` to match Tauri v2's `wry`
//! dependency graph exactly, keeping zero COM type mismatch with `windows = "0.58"`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, WebviewWindow};

pub const PERMISSION_REQUEST_EVENT: &str = "vjexa-permission-request";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaPermissionKind {
    Camera,
    Mic,
    Midi,
}

impl MediaPermissionKind {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "camera" | "video" => Ok(Self::Camera),
            "mic" | "microphone" | "audio" => Ok(Self::Mic),
            "midi" | "midi_sysex" | "midi-sysex" => Ok(Self::Midi),
            other => Err(format!("Unsupported media permission kind: {}", other)),
        }
    }

    pub fn as_frontend_str(self) -> &'static str {
        match self {
            Self::Camera => "camera",
            Self::Mic => "mic",
            Self::Midi => "midi",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionPolicy {
    #[default]
    Ask,
    Allow,
    Deny,
}

impl PermissionPolicy {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" | "prompt" | "default" => Ok(Self::Ask),
            "allow" | "grant" => Ok(Self::Allow),
            "deny" | "block" => Ok(Self::Deny),
            other => Err(format!("Unsupported permission policy: {}", other)),
        }
    }

    pub fn parse_lossy(raw: Option<&str>) -> Self {
        raw.and_then(|s| Self::parse(s).ok())
            .unwrap_or(Self::Ask)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Allow => "allow",
            Self::Deny => "deny",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PermissionRequestEventPayload {
    pub id: u64,
    pub kind: &'static str,
}

#[derive(Debug, Clone, Copy, Default)]
struct PolicyValues {
    camera: PermissionPolicy,
    mic: PermissionPolicy,
    midi: PermissionPolicy,
}

/// Tauri-managed, `Send + Sync` policy state shared between IPC commands and the
/// WebView2 `PermissionRequested` handler.
///
/// Actual COM deferral objects (`ICoreWebView2PermissionRequestedEventArgs` +
/// `ICoreWebView2Deferral`) stay strictly on the WebView2 UI thread inside a
/// `thread_local!` map so no `unsafe impl Send/Sync` is ever needed.
pub struct MediaPermissionState {
    policies: Mutex<PolicyValues>,
    next_id: AtomicU64,
    pending_kinds: Mutex<HashMap<u64, MediaPermissionKind>>,
}

impl Default for MediaPermissionState {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaPermissionState {
    pub fn new() -> Self {
        Self {
            policies: Mutex::new(PolicyValues::default()),
            next_id: AtomicU64::new(1),
            pending_kinds: Mutex::new(HashMap::new()),
        }
    }

    pub fn get_policy(&self, kind: MediaPermissionKind) -> PermissionPolicy {
        self.policies
            .lock()
            .map(|p| match kind {
                MediaPermissionKind::Camera => p.camera,
                MediaPermissionKind::Mic => p.mic,
                MediaPermissionKind::Midi => p.midi,
            })
            .unwrap_or(PermissionPolicy::Ask)
    }

    pub fn set_policy(&self, kind: MediaPermissionKind, policy: PermissionPolicy) {
        if let Ok(mut p) = self.policies.lock() {
            match kind {
                MediaPermissionKind::Camera => p.camera = policy,
                MediaPermissionKind::Mic => p.mic = policy,
                MediaPermissionKind::Midi => p.midi = policy,
            }
        }
    }

    #[cfg(test)]
    pub fn reset_all(&self) {
        if let Ok(mut p) = self.policies.lock() {
            p.camera = PermissionPolicy::Ask;
            p.mic = PermissionPolicy::Ask;
            p.midi = PermissionPolicy::Ask;
        }
    }

    pub fn load_from_prefs_json(&self, raw: &str) {
        let (camera, mic, midi) = parse_permissions_from_prefs_json(raw);
        self.set_policy(MediaPermissionKind::Camera, camera);
        self.set_policy(MediaPermissionKind::Mic, mic);
        self.set_policy(MediaPermissionKind::Midi, midi);
    }

    pub fn allocate_pending_request(&self, kind: MediaPermissionKind) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.pending_kinds.lock() {
            map.insert(id, kind);
        }
        id
    }

    pub fn take_pending_kind(&self, request_id: u64) -> Option<MediaPermissionKind> {
        self.pending_kinds
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&request_id))
    }
}

/// Extracts `(camera, mic, midi)` permission policies from `preferences.json`.
/// Missing or malformed values safely default to `PermissionPolicy::Ask`
/// (backward-compatible with older saved preferences lacking `midi`).
pub fn parse_permissions_from_prefs_json(
    raw: &str,
) -> (PermissionPolicy, PermissionPolicy, PermissionPolicy) {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return (
            PermissionPolicy::Ask,
            PermissionPolicy::Ask,
            PermissionPolicy::Ask,
        );
    };
    let perms = val.get("permissions").and_then(Value::as_object);
    let camera = PermissionPolicy::parse_lossy(
        perms.and_then(|o| o.get("camera")).and_then(Value::as_str),
    );
    let mic = PermissionPolicy::parse_lossy(
        perms.and_then(|o| o.get("mic")).and_then(Value::as_str),
    );
    let midi = PermissionPolicy::parse_lossy(
        perms.and_then(|o| o.get("midi")).and_then(Value::as_str),
    );
    (camera, mic, midi)
}

/// Merges a remembered permission choice into existing `preferences.json` content
/// without overwriting any other user preferences.
pub fn merge_permission_into_prefs_json(
    existing_raw: Option<&str>,
    kind: MediaPermissionKind,
    policy: PermissionPolicy,
) -> String {
    let mut root: Map<String, Value> = existing_raw
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|v| match v {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default();

    let mut perms_obj = match root.remove("permissions") {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    perms_obj.insert(
        kind.as_frontend_str().to_string(),
        Value::String(policy.as_str().to_string()),
    );
    root.insert("permissions".to_string(), Value::Object(perms_obj));

    serde_json::to_string_pretty(&Value::Object(root)).unwrap_or_else(|_| "{}".to_string())
}

#[tauri::command]
pub fn set_media_permission_policy(
    state: tauri::State<'_, MediaPermissionState>,
    kind: String,
    policy: String,
) -> Result<(), String> {
    let parsed_kind = MediaPermissionKind::parse(&kind)?;
    let parsed_policy = PermissionPolicy::parse(&policy)?;
    state.set_policy(parsed_kind, parsed_policy);
    Ok(())
}

pub(crate) fn apply_resolution_policy(
    state: &MediaPermissionState,
    kind: MediaPermissionKind,
    policy: PermissionPolicy,
    remember: bool,
) {
    if remember {
        state.set_policy(kind, policy);
    }
}

#[tauri::command]
pub async fn resolve_media_permission_request(
    app: AppHandle,
    state: tauri::State<'_, MediaPermissionState>,
    request_id: u64,
    allow: bool,
    remember: bool,
) -> Result<(), String> {
    let policy = if allow {
        PermissionPolicy::Allow
    } else {
        PermissionPolicy::Deny
    };

    if let Some(kind) = state.take_pending_kind(request_id) {
        apply_resolution_policy(&state, kind, policy, remember);
        if remember {
            let existing = crate::read_preferences_raw(&app);
            let merged = merge_permission_into_prefs_json(existing.as_deref(), kind, policy);
            if let Err(err) = crate::write_preferences_raw(&app, &merged) {
                eprintln!("Failed to persist media permission preference: {}", err);
            }
        }
    }

    #[cfg(windows)]
    {
        win_impl::resolve_deferred_request(&app, request_id, allow)?;
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, request_id, allow);
    }

    Ok(())
}

pub fn install_permission_handler(window: &WebviewWindow, app: AppHandle) {
    #[cfg(windows)]
    {
        win_impl::install(window, app);
    }
    #[cfg(not(windows))]
    {
        let _ = (window, app);
    }
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::cell::RefCell;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::{Emitter, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Deferral, ICoreWebView2PermissionRequestedEventArgs,
        ICoreWebView2PermissionRequestedEventArgs2, ICoreWebView2PermissionRequestedEventArgs3,
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
        COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
        COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE, COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
        COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES,
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY,
    };
    use webview2_com::PermissionRequestedEventHandler;
    use windows_core::Interface;

    struct DeferredPermission {
        args: ICoreWebView2PermissionRequestedEventArgs,
        deferral: ICoreWebView2Deferral,
    }

    thread_local! {
        // Strictly accessed on the WebView2 UI thread so COM interfaces never cross threads.
        static PENDING_WEBVIEW_PERMISSIONS: RefCell<HashMap<u64, DeferredPermission>> =
            RefCell::new(HashMap::new());
    }

    fn apply_args_decision(args: &ICoreWebView2PermissionRequestedEventArgs, allow: bool) {
        unsafe {
            // Best-effort: prevent WebView2's internal profile from overriding VJexa's Settings.
            if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                let _ = args3.SetSavesInProfile(false);
            }
            let state = if allow {
                COREWEBVIEW2_PERMISSION_STATE_ALLOW
            } else {
                COREWEBVIEW2_PERMISSION_STATE_DENY
            };
            let _ = args.SetState(state);
            if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                let _ = args2.SetHandled(true);
            }
        }
    }

    pub fn install(window: &WebviewWindow, app: AppHandle) {
        let _ = window.with_webview(move |platform_webview| {
            let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
                let controller = platform_webview.controller();
                let Ok(core) = controller.CoreWebView2() else {
                    return;
                };

                let app_cb = app.clone();
                let handler = PermissionRequestedEventHandler::create(Box::new(move |_sender, args| {
                    let _ = catch_unwind(AssertUnwindSafe(|| {
                        let Some(args) = args else {
                            return;
                        };
                        let mut raw_kind = COREWEBVIEW2_PERMISSION_KIND::default();
                        if args.PermissionKind(&mut raw_kind).is_err() {
                            return;
                        }
                        let kind = match raw_kind {
                            COREWEBVIEW2_PERMISSION_KIND_CAMERA => MediaPermissionKind::Camera,
                            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => MediaPermissionKind::Mic,
                            // WebView2 emits MIDI_SYSTEM_EXCLUSIVE_MESSAGES even for
                            // `requestMIDIAccess({ sysex: false })` on newer Chromium/Edge builds.
                            COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES => {
                                MediaPermissionKind::Midi
                            }
                            // Live VJ playback triggers audio/video automatically on deck cues.
                            COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY => {
                                apply_args_decision(&args, true);
                                return;
                            }
                            // Deny unused browser capabilities silently so no raw
                            // `http://tauri.localhost wants to...` WebView2 popup can ever appear.
                            COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ
                            | COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS
                            | COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION
                            | COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS
                            | COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS
                            | COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE
                            | COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS
                            | _ => {
                                apply_args_decision(&args, false);
                                return;
                            }
                        };

                        let perm_state = app_cb.state::<MediaPermissionState>();
                        match perm_state.get_policy(kind) {
                            PermissionPolicy::Allow => {
                                apply_args_decision(&args, true);
                            }
                            PermissionPolicy::Deny => {
                                apply_args_decision(&args, false);
                            }
                            PermissionPolicy::Ask => {
                                if let Ok(args3) =
                                    args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()
                                {
                                    let _ = args3.SetSavesInProfile(false);
                                }
                                let Ok(deferral) = args.GetDeferral() else {
                                    // If deferral fails, deny safely instead of showing the white popup.
                                    apply_args_decision(&args, false);
                                    return;
                                };
                                if let Ok(args2) =
                                    args.cast::<ICoreWebView2PermissionRequestedEventArgs2>()
                                {
                                    let _ = args2.SetHandled(true);
                                }
                                let id = perm_state.allocate_pending_request(kind);
                                PENDING_WEBVIEW_PERMISSIONS.with(|map| {
                                    map.borrow_mut().insert(
                                        id,
                                        DeferredPermission {
                                            args: args.clone(),
                                            deferral,
                                        },
                                    );
                                });
                                if app_cb
                                    .emit(
                                        PERMISSION_REQUEST_EVENT,
                                        PermissionRequestEventPayload {
                                            id,
                                            kind: kind.as_frontend_str(),
                                        },
                                    )
                                    .is_err()
                                {
                                    let _ = perm_state.take_pending_kind(id);
                                    let entry = PENDING_WEBVIEW_PERMISSIONS
                                        .with(|map| map.borrow_mut().remove(&id));
                                    if let Some(pending) = entry {
                                        apply_args_decision(&pending.args, false);
                                        let _ = pending.deferral.Complete();
                                    }
                                }
                            }
                        }
                    }));
                    Ok(())
                }));

                let mut token = 0i64;
                let _ = core.add_PermissionRequested(&handler, &mut token);
            }));
        });
    }

    pub fn resolve_deferred_request(
        app: &AppHandle,
        request_id: u64,
        allow: bool,
    ) -> Result<(), String> {
        let (tx, rx) = mpsc::sync_channel::<()>(1);
        app.run_on_main_thread(move || {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                let entry = PENDING_WEBVIEW_PERMISSIONS.with(|map| map.borrow_mut().remove(&request_id));
                if let Some(pending) = entry {
                    apply_args_decision(&pending.args, allow);
                    unsafe {
                        let _ = pending.deferral.Complete();
                    }
                }
            }));
            let _ = tx.send(());
        })
        .map_err(|e| format!("Failed to dispatch permission resolution: {}", e))?;

        let _ = rx.recv_timeout(Duration::from_secs(2));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_kinds_and_policies_with_safe_defaults() {
        assert_eq!(
            MediaPermissionKind::parse("camera").unwrap(),
            MediaPermissionKind::Camera
        );
        assert_eq!(
            MediaPermissionKind::parse("microphone").unwrap(),
            MediaPermissionKind::Mic
        );
        assert_eq!(
            MediaPermissionKind::parse("mic").unwrap(),
            MediaPermissionKind::Mic
        );
        assert_eq!(
            MediaPermissionKind::parse("midi").unwrap(),
            MediaPermissionKind::Midi
        );
        assert_eq!(
            MediaPermissionKind::parse("midi_sysex").unwrap(),
            MediaPermissionKind::Midi
        );
        assert_eq!(
            MediaPermissionKind::parse("midi-sysex").unwrap(),
            MediaPermissionKind::Midi
        );
        assert_eq!(MediaPermissionKind::Midi.as_frontend_str(), "midi");
        assert!(MediaPermissionKind::parse("geolocation").is_err());

        assert_eq!(PermissionPolicy::parse("ask").unwrap(), PermissionPolicy::Ask);
        assert_eq!(PermissionPolicy::parse("allow").unwrap(), PermissionPolicy::Allow);
        assert_eq!(PermissionPolicy::parse("deny").unwrap(), PermissionPolicy::Deny);
        assert!(PermissionPolicy::parse("invalid").is_err());
        assert_eq!(PermissionPolicy::parse_lossy(None), PermissionPolicy::Ask);
        assert_eq!(
            PermissionPolicy::parse_lossy(Some("corrupt")),
            PermissionPolicy::Ask
        );
    }

    #[test]
    fn state_machine_supports_allow_deny_reset_and_pending_requests() {
        let st = MediaPermissionState::new();
        assert_eq!(st.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Ask);
        assert_eq!(st.get_policy(MediaPermissionKind::Mic), PermissionPolicy::Ask);
        assert_eq!(st.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Ask);

        st.set_policy(MediaPermissionKind::Mic, PermissionPolicy::Allow);
        assert_eq!(st.get_policy(MediaPermissionKind::Mic), PermissionPolicy::Allow);
        assert_eq!(st.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Ask);
        assert_eq!(st.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Ask);

        st.set_policy(MediaPermissionKind::Camera, PermissionPolicy::Deny);
        assert_eq!(st.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Deny);

        st.set_policy(MediaPermissionKind::Midi, PermissionPolicy::Allow);
        assert_eq!(st.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Allow);

        let id1 = st.allocate_pending_request(MediaPermissionKind::Mic);
        let id2 = st.allocate_pending_request(MediaPermissionKind::Camera);
        let id3 = st.allocate_pending_request(MediaPermissionKind::Midi);
        assert_ne!(id1, id2);
        assert_ne!(id2, id3);
        assert_ne!(id1, id3);
        assert_eq!(st.take_pending_kind(id1), Some(MediaPermissionKind::Mic));
        assert_eq!(st.take_pending_kind(id1), None);
        assert_eq!(st.take_pending_kind(id2), Some(MediaPermissionKind::Camera));
        assert_eq!(st.take_pending_kind(id3), Some(MediaPermissionKind::Midi));
        assert_eq!(st.take_pending_kind(id3), None);

        st.reset_all();
        assert_eq!(st.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Ask);
        assert_eq!(st.get_policy(MediaPermissionKind::Mic), PermissionPolicy::Ask);
        assert_eq!(st.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Ask);
    }

    #[test]
    fn preferences_json_load_and_merge_preserve_unrelated_keys() {
        let raw = r#"{"width":1920,"permissions":{"camera":"allow","mic":"deny"}}"#;
        let (cam, mic, midi) = parse_permissions_from_prefs_json(raw);
        assert_eq!(cam, PermissionPolicy::Allow);
        assert_eq!(mic, PermissionPolicy::Deny);
        // Legacy saved preferences without `midi` safely default to Ask.
        assert_eq!(midi, PermissionPolicy::Ask);

        let merged =
            merge_permission_into_prefs_json(Some(raw), MediaPermissionKind::Mic, PermissionPolicy::Ask);
        let merged_midi = merge_permission_into_prefs_json(
            Some(&merged),
            MediaPermissionKind::Midi,
            PermissionPolicy::Allow,
        );
        let v: Value = serde_json::from_str(&merged_midi).unwrap();
        assert_eq!(v["width"], 1920);
        assert_eq!(v["permissions"]["camera"], "allow");
        assert_eq!(v["permissions"]["mic"], "ask");
        assert_eq!(v["permissions"]["midi"], "allow");

        let from_empty = merge_permission_into_prefs_json(
            None,
            MediaPermissionKind::Camera,
            PermissionPolicy::Allow,
        );
        let (cam2, mic2, midi2) = parse_permissions_from_prefs_json(&from_empty);
        assert_eq!(cam2, PermissionPolicy::Allow);
        assert_eq!(mic2, PermissionPolicy::Ask);
        assert_eq!(midi2, PermissionPolicy::Ask);
    }

    #[test]
    fn state_loads_midi_policy_from_prefs_json_backward_compatibly() {
        let state = MediaPermissionState::new();
        state.load_from_prefs_json(r#"{"permissions":{"camera":"allow","mic":"deny"}}"#);
        assert_eq!(state.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Allow);
        assert_eq!(state.get_policy(MediaPermissionKind::Mic), PermissionPolicy::Deny);
        assert_eq!(state.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Ask);

        state.load_from_prefs_json(
            r#"{"permissions":{"camera":"ask","mic":"ask","midi":"deny"}}"#,
        );
        assert_eq!(state.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Deny);
    }

    #[test]
    fn resolution_policy_only_persists_when_remember_is_true() {
        let state = MediaPermissionState::new();
        assert_eq!(state.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Ask);
        assert_eq!(state.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Ask);

        apply_resolution_policy(&state, MediaPermissionKind::Camera, PermissionPolicy::Deny, false);
        assert_eq!(state.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Ask);

        apply_resolution_policy(&state, MediaPermissionKind::Camera, PermissionPolicy::Allow, false);
        assert_eq!(state.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Ask);

        apply_resolution_policy(&state, MediaPermissionKind::Camera, PermissionPolicy::Deny, true);
        assert_eq!(state.get_policy(MediaPermissionKind::Camera), PermissionPolicy::Deny);

        apply_resolution_policy(&state, MediaPermissionKind::Midi, PermissionPolicy::Allow, false);
        assert_eq!(state.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Ask);

        apply_resolution_policy(&state, MediaPermissionKind::Midi, PermissionPolicy::Allow, true);
        assert_eq!(state.get_policy(MediaPermissionKind::Midi), PermissionPolicy::Allow);
    }
}
