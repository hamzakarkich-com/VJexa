//! External Windows Video I/O interop: **Spout2** (zero-copy DXGI shared handle)
//! and **NDI** (optional dynamic `LoadLibraryW` runtime DLL loader).
//!
//! - Disabled by default; never bundles proprietary NDI SDK binaries.
//! - Compiles cleanly on non-Windows targets and default CI builds (`default = []`)
//!   without enabling `--features spout` or `--features ndi`.
//! - Reports `spout_active` / `ndi_active` strictly from live active senders — never
//!   `true` when disabled, feature-gated out, missing runtime DLL, or failed init.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Spout2 protocol constants matching `SpoutSenderNames.h`.
pub const SPOUT_MAX_SENDERS: usize = 64;
pub const SPOUT_SENDER_NAME_LENGTH: usize = 256;
pub const SPOUT_SENDER_NAMES_MAP_BYTES: usize = SPOUT_MAX_SENDERS * SPOUT_SENDER_NAME_LENGTH;
pub const SPOUT_SHARED_INFO_BYTES: usize = 280;

/// NDI video FourCC (`'B','G','R','A'`, little-endian).
pub const NDI_FOURCC_BGRA: u32 = u32::from_le_bytes(*b"BGRA");
/// NDI progressive frame format constant (`NDIlib_frame_format_type_progressive`).
pub const NDI_FRAME_FORMAT_PROGRESSIVE: i32 = 1;
/// NDI synthesized timecode sentinel (`NDIlib_send_timecode_synthesize`).
pub const NDI_SEND_TIMECODE_SYNTHESIZE: i64 = i64::MAX;

/// User-configured external video I/O toggles (all off by default).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalVideoIoConfig {
    pub spout_sender_enabled: bool,
    pub spout_sender_name: String,
    pub ndi_sender_enabled: bool,
    pub ndi_sender_name: String,
}

impl Default for ExternalVideoIoConfig {
    fn default() -> Self {
        Self {
            spout_sender_enabled: false,
            spout_sender_name: "VJexa Output".to_string(),
            ndi_sender_enabled: false,
            ndi_sender_name: "VJexa Output".to_string(),
        }
    }
}

/// Live runtime state reported by the D3D11 presenter thread.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExternalVideoIoRuntimeState {
    pub spout_active: bool,
    pub spout_error: Option<String>,
    pub ndi_active: bool,
    pub ndi_error: Option<String>,
}

/// Honest status snapshot for Spout2 and NDI senders.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalVideoIoStatus {
    pub spout_compiled: bool,
    pub spout_active: bool,
    pub spout_sender_name: String,
    #[serde(default)]
    pub spout_error: Option<String>,
    pub ndi_compiled: bool,
    pub ndi_runtime_found: bool,
    pub ndi_runtime_path: Option<String>,
    pub ndi_active: bool,
    pub ndi_sender_name: String,
    #[serde(default)]
    pub ndi_error: Option<String>,
}

/// Spout2 `SharedTextureInfo` binary layout (exact 280 bytes, matching `SpoutSenderNames.h`).
#[repr(C)]
#[derive(Clone, Copy)]
pub struct SpoutSharedTextureInfo {
    pub share_handle: u32,
    pub width: u32,
    pub height: u32,
    pub format: u32,
    pub usage: u32,
    pub description: [u16; 128],
    pub partner_id: u32,
}

impl Default for SpoutSharedTextureInfo {
    fn default() -> Self {
        Self {
            share_handle: 0,
            width: 0,
            height: 0,
            format: 0,
            usage: 0,
            description: [0u16; 128],
            partner_id: 0,
        }
    }
}

/// Official NDI `NDIlib_send_create_t` C ABI layout (x64 Windows: 24 bytes).
#[repr(C)]
pub struct NdiSendCreateSettings {
    pub p_ndi_name: *const std::ffi::c_char,
    pub p_groups: *const std::ffi::c_char,
    pub clock_video: bool,
    pub clock_audio: bool,
}

/// Official NDI `NDIlib_video_frame_v2_t` C ABI layout (x64 Windows: 72 bytes).
#[repr(C)]
pub struct NdiVideoFrameV2 {
    pub xres: i32,
    pub yres: i32,
    pub fourcc: u32,
    pub frame_rate_n: i32,
    pub frame_rate_d: i32,
    pub picture_aspect_ratio: f32,
    pub frame_format_type: i32,
    pub timecode: i64,
    pub p_data: *const u8,
    pub line_stride_in_bytes: i32,
    pub p_metadata: *const std::ffi::c_char,
    pub timestamp: i64,
}

pub const fn is_spout_compiled() -> bool {
    cfg!(all(windows, feature = "spout"))
}

pub const fn is_ndi_compiled() -> bool {
    cfg!(all(windows, feature = "ndi"))
}

/// Sanitizes a Spout2 or NDI stream name (control-char free, non-empty, <= 64 chars).
pub fn sanitize_sender_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() && *c != '\\' && *c != '/')
        .take(64)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Discovers a user-installed NDI runtime DLL without bundling SDK binaries.
pub fn locate_ndi_runtime_dll() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let dll_name = "Processing.NDI.Lib.x64.dll";
    let env_dirs: Vec<PathBuf> = ["NDI_RUNTIME_DIR_V6", "NDI_RUNTIME_DIR_V5", "NDI_RUNTIME_DIR_V4"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .collect();
    let fallbacks = [
        PathBuf::from(r"C:\Program Files\NDI\NDI 6 Runtime\v6"),
        PathBuf::from(r"C:\Program Files\NDI\NDI 5 Runtime\v5"),
    ];
    find_ndi_dll_in_dirs(env_dirs.iter().chain(fallbacks.iter()).map(PathBuf::as_path), dll_name)
}

/// Pure helper checking candidate directories for the NDI runtime DLL (testable on all OSes).
pub fn find_ndi_dll_in_dirs<'a, I>(dirs: I, dll_name: &str) -> Option<PathBuf>
where
    I: IntoIterator<Item = &'a Path>,
{
    for dir in dirs {
        if !dir.is_absolute() {
            continue;
        }
        let candidate = dir.join(dll_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Resolves honest status strictly enforcing compile-time feature gates and runtime presence.
pub fn query_external_io_status_with_runtime(
    cfg: &ExternalVideoIoConfig,
    runtime: &ExternalVideoIoRuntimeState,
) -> ExternalVideoIoStatus {
    let ndi_path = locate_ndi_runtime_dll();
    let spout_compiled = is_spout_compiled();
    let ndi_compiled = is_ndi_compiled();
    let ndi_runtime_found = ndi_path.is_some();

    let spout_name = sanitize_sender_name(&cfg.spout_sender_name, "VJexa Output");
    let ndi_name = sanitize_sender_name(&cfg.ndi_sender_name, "VJexa Output");

    let spout_active = cfg.spout_sender_enabled && spout_compiled && runtime.spout_active;
    let ndi_active =
        cfg.ndi_sender_enabled && ndi_compiled && ndi_runtime_found && runtime.ndi_active;

    let spout_error = if !cfg.spout_sender_enabled {
        None
    } else if !spout_compiled {
        Some("Spout2 support is not compiled in this build (--features spout).".to_string())
    } else {
        runtime.spout_error.clone()
    };

    let ndi_error = if !cfg.ndi_sender_enabled {
        None
    } else if !ndi_compiled {
        Some("NDI support is not compiled in this build (--features ndi).".to_string())
    } else if !ndi_runtime_found {
        Some("NDI runtime DLL (Processing.NDI.Lib.x64.dll) was not found on this machine.".to_string())
    } else {
        runtime.ndi_error.clone()
    };

    ExternalVideoIoStatus {
        spout_compiled,
        spout_active,
        spout_sender_name: spout_name,
        spout_error,
        ndi_compiled,
        ndi_runtime_found,
        ndi_runtime_path: ndi_path.map(|p| p.to_string_lossy().into_owned()),
        ndi_active,
        ndi_sender_name: ndi_name,
        ndi_error,
    }
}

/// Builds an honest status snapshot assuming no live sender handles are attached.
pub fn query_external_io_status(cfg: &ExternalVideoIoConfig) -> ExternalVideoIoStatus {
    query_external_io_status_with_runtime(cfg, &ExternalVideoIoRuntimeState::default())
}

/// Registers a sender name into a raw Spout2 `SpoutSenderNames` shared-memory slot table.
pub fn spout_registry_insert(buf: &mut [u8], name: &str) -> bool {
    if buf.len() < SPOUT_SENDER_NAMES_MAP_BYTES {
        return false;
    }
    let name_bytes = name.as_bytes();
    let max_copy = name_bytes.len().min(SPOUT_SENDER_NAME_LENGTH - 1);
    let target = &name_bytes[..max_copy];

    let mut free_slot: Option<usize> = None;
    for slot in 0..SPOUT_MAX_SENDERS {
        let base = slot * SPOUT_SENDER_NAME_LENGTH;
        let slice = &buf[base..base + SPOUT_SENDER_NAME_LENGTH];
        let existing_len = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
        if existing_len == 0 {
            if free_slot.is_none() {
                free_slot = Some(slot);
            }
        } else if &slice[..existing_len] == target {
            return true;
        }
    }
    let Some(slot) = free_slot else {
        return false;
    };
    let base = slot * SPOUT_SENDER_NAME_LENGTH;
    buf[base..base + SPOUT_SENDER_NAME_LENGTH].fill(0);
    buf[base..base + max_copy].copy_from_slice(target);
    true
}

/// Removes a sender name from a raw Spout2 `SpoutSenderNames` shared-memory slot table.
pub fn spout_registry_remove(buf: &mut [u8], name: &str) -> bool {
    if buf.len() < SPOUT_SENDER_NAMES_MAP_BYTES {
        return false;
    }
    let name_bytes = name.as_bytes();
    let max_copy = name_bytes.len().min(SPOUT_SENDER_NAME_LENGTH - 1);
    let target = &name_bytes[..max_copy];

    let mut removed = false;
    for slot in 0..SPOUT_MAX_SENDERS {
        let base = slot * SPOUT_SENDER_NAME_LENGTH;
        let slice = &buf[base..base + SPOUT_SENDER_NAME_LENGTH];
        let existing_len = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
        if existing_len == target.len() && &slice[..existing_len] == target {
            buf[base..base + SPOUT_SENDER_NAME_LENGTH].fill(0);
            removed = true;
        }
    }
    removed
}

#[cfg(all(windows, feature = "spout"))]
pub mod spout_win {
    //! Real DXGI shared-handle Spout2 sender publishing the final composited
    //! D3D11 backbuffer texture with zero CPU readback.

    use super::{
        sanitize_sender_name, spout_registry_insert, spout_registry_remove,
        SpoutSharedTextureInfo, SPOUT_SENDER_NAMES_MAP_BYTES, SPOUT_SENDER_NAME_LENGTH,
        SPOUT_SHARED_INFO_BYTES,
    };
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows::core::{w, Interface, PCWSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows::Win32::Graphics::Direct3D11::{
        ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET,
        D3D11_BIND_SHADER_RESOURCE, D3D11_RESOURCE_MISC_SHARED,
        D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
    };
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
    use windows::Win32::Graphics::Dxgi::{IDXGIKeyedMutex, IDXGIResource};
    use windows::Win32::System::Memory::{
        CreateFileMappingW, MapViewOfFile, UnmapViewOfFile, FILE_MAP_ALL_ACCESS,
        MEMORY_MAPPED_VIEW_ADDRESS, PAGE_READWRITE,
    };

    fn wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    struct NamedSharedMemory {
        handle: HANDLE,
        view: MEMORY_MAPPED_VIEW_ADDRESS,
        len: usize,
    }

    impl NamedSharedMemory {
        fn open_or_create(name_wide: PCWSTR, len: usize) -> Result<Self, String> {
            let handle = unsafe {
                CreateFileMappingW(
                    INVALID_HANDLE_VALUE,
                    None,
                    PAGE_READWRITE,
                    0,
                    len as u32,
                    name_wide,
                )
            }
            .map_err(|e| format!("Spout2 CreateFileMappingW failed: {}", e))?;
            if handle.is_invalid() {
                return Err("Spout2 CreateFileMappingW returned invalid handle".to_string());
            }
            let view = unsafe { MapViewOfFile(handle, FILE_MAP_ALL_ACCESS, 0, 0, len) };
            if view.Value.is_null() {
                unsafe {
                    let _ = CloseHandle(handle);
                }
                return Err("Spout2 MapViewOfFile returned null".to_string());
            }
            Ok(Self { handle, view, len })
        }

        fn as_bytes_mut(&mut self) -> &mut [u8] {
            unsafe { std::slice::from_raw_parts_mut(self.view.Value as *mut u8, self.len) }
        }
    }

    impl Drop for NamedSharedMemory {
        fn drop(&mut self) {
            unsafe {
                if !self.view.Value.is_null() {
                    let _ = UnmapViewOfFile(self.view);
                }
                if !self.handle.is_invalid() {
                    let _ = CloseHandle(self.handle);
                }
            }
        }
    }

    /// Active Spout2 GPU texture sender bound to a single D3D11 device.
    pub struct Spout2Sender {
        sender_name: String,
        width: u32,
        height: u32,
        shared_tex: ID3D11Texture2D,
        keyed_mutex: Option<IDXGIKeyedMutex>,
        _shared_info_map: NamedSharedMemory,
        registry_map: NamedSharedMemory,
    }

    impl Spout2Sender {
        pub fn new(
            device: &ID3D11Device,
            raw_sender_name: &str,
            width: u32,
            height: u32,
        ) -> Result<Self, String> {
            debug_assert_eq!(std::mem::size_of::<SpoutSharedTextureInfo>(), SPOUT_SHARED_INFO_BYTES);
            let sender_name = sanitize_sender_name(raw_sender_name, "VJexa Output");
            let w = width.max(1);
            let h = height.max(1);

            // Prefer keyed mutex for tear-free cross-process sharing; fall back to plain SHARED.
            let (shared_tex, keyed_mutex) =
                match create_shared_texture(device, w, h, D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX.0 as u32) {
                    Ok(tex) => {
                        let mutex = tex.cast::<IDXGIKeyedMutex>().ok();
                        (tex, mutex)
                    }
                    Err(_) => {
                        let tex = create_shared_texture(device, w, h, D3D11_RESOURCE_MISC_SHARED.0 as u32)?;
                        (tex, None)
                    }
                };

            let dxgi_res: IDXGIResource = shared_tex
                .cast()
                .map_err(|e| format!("Spout2 cast IDXGIResource failed: {}", e))?;
            let share_handle = unsafe { dxgi_res.GetSharedHandle() }
                .map_err(|e| format!("Spout2 GetSharedHandle failed: {}", e))?;
            if share_handle.is_invalid() {
                return Err("Spout2 DXGI GetSharedHandle returned invalid handle".to_string());
            }

            let info_name = wide_null(&sender_name);
            let mut shared_info_map =
                NamedSharedMemory::open_or_create(PCWSTR(info_name.as_ptr()), SPOUT_SHARED_INFO_BYTES)?;

            let mut info = SpoutSharedTextureInfo {
                share_handle: share_handle.0 as usize as u32,
                width: w,
                height: h,
                format: DXGI_FORMAT_B8G8R8A8_UNORM.0 as u32,
                usage: 0,
                description: [0u16; 128],
                partner_id: 0,
            };
            let desc_wide = wide_null("VJexa");
            let copy_len = desc_wide.len().min(info.description.len());
            info.description[..copy_len].copy_from_slice(&desc_wide[..copy_len]);

            unsafe {
                ptr::copy_nonoverlapping(
                    &info as *const SpoutSharedTextureInfo as *const u8,
                    shared_info_map.as_bytes_mut().as_mut_ptr(),
                    SPOUT_SHARED_INFO_BYTES,
                );
            }

            let mut registry_map =
                NamedSharedMemory::open_or_create(w!("SpoutSenderNames"), SPOUT_SENDER_NAMES_MAP_BYTES)?;
            if !spout_registry_insert(registry_map.as_bytes_mut(), &sender_name) {
                return Err("Spout2 sender registry is full (64 senders)".to_string());
            }

            // Set ActiveSender only if no sender is currently registered as active.
            if let Ok(mut active_map) =
                NamedSharedMemory::open_or_create(w!("ActiveSender"), SPOUT_SENDER_NAME_LENGTH)
            {
                let bytes = active_map.as_bytes_mut();
                if bytes[0] == 0 {
                    let nb = sender_name.as_bytes();
                    let n = nb.len().min(SPOUT_SENDER_NAME_LENGTH - 1);
                    bytes.fill(0);
                    bytes[..n].copy_from_slice(&nb[..n]);
                }
            }

            Ok(Self {
                sender_name,
                width: w,
                height: h,
                shared_tex,
                keyed_mutex,
                _shared_info_map: shared_info_map,
                registry_map,
            })
        }

        pub fn matches(&self, sender_name: &str, width: u32, height: u32) -> bool {
            self.sender_name == sanitize_sender_name(sender_name, "VJexa Output")
                && self.width == width
                && self.height == height
        }

        /// Publishes a composited D3D11 GPU texture with zero CPU readback.
        pub fn publish_texture(
            &self,
            context: &ID3D11DeviceContext,
            source: &ID3D11Texture2D,
        ) -> Result<(), String> {
            if let Some(mutex) = self.keyed_mutex.as_ref() {
                // Short timeout prevents deadlocking the presenter if a receiver stalls or exits.
                let hr = unsafe { mutex.AcquireSync(0, 5) };
                if hr.is_err() {
                    return Ok(());
                }
                unsafe {
                    context.CopyResource(&self.shared_tex, source);
                    context.Flush();
                    let _ = mutex.ReleaseSync(0);
                }
            } else {
                unsafe {
                    context.CopyResource(&self.shared_tex, source);
                    context.Flush();
                }
            }
            Ok(())
        }
    }

    impl Drop for Spout2Sender {
        fn drop(&mut self) {
            spout_registry_remove(self.registry_map.as_bytes_mut(), &self.sender_name);
            if let Ok(mut active_map) =
                NamedSharedMemory::open_or_create(w!("ActiveSender"), SPOUT_SENDER_NAME_LENGTH)
            {
                let bytes = active_map.as_bytes_mut();
                let len = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
                if &bytes[..len] == self.sender_name.as_bytes() {
                    bytes.fill(0);
                }
            }
        }
    }

    fn create_shared_texture(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        misc_flags: u32,
    ) -> Result<ID3D11Texture2D, String> {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
            CPUAccessFlags: 0,
            MiscFlags: misc_flags,
        };
        let mut tex_opt: Option<ID3D11Texture2D> = None;
        unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex_opt)) }
            .map_err(|e| format!("Spout2 CreateTexture2D failed: {}", e))?;
        tex_opt.ok_or_else(|| "Spout2 CreateTexture2D returned None".to_string())
    }
}

#[cfg(all(windows, feature = "ndi"))]
pub mod ndi_win {
    //! Dynamic `LoadLibraryW` + `GetProcAddress` NDI sender using a user-installed
    //! `Processing.NDI.Lib.x64.dll` (zero bundled proprietary binaries).

    use super::{
        locate_ndi_runtime_dll, sanitize_sender_name, NdiSendCreateSettings, NdiVideoFrameV2,
        NDI_FOURCC_BGRA, NDI_FRAME_FORMAT_PROGRESSIVE, NDI_SEND_TIMECODE_SYNTHESIZE,
    };
    use std::ffi::{c_void, CString, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows::core::{s, Interface, PCSTR, PCWSTR};
    use windows::Win32::Foundation::{FreeLibrary, HMODULE};
    use windows::Win32::Graphics::Direct3D11::{
        ID3D11Device, ID3D11DeviceContext, ID3D11Resource, ID3D11Texture2D,
        D3D11_CPU_ACCESS_READ, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_TEXTURE2D_DESC,
        D3D11_USAGE_STAGING,
    };
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    type FnNdiInitialize = unsafe extern "C" fn() -> bool;
    type FnNdiDestroy = unsafe extern "C" fn();
    type FnNdiSendCreate = unsafe extern "C" fn(*const NdiSendCreateSettings) -> *mut c_void;
    type FnNdiSendDestroy = unsafe extern "C" fn(*mut c_void);
    type FnNdiSendVideoV2 = unsafe extern "C" fn(*mut c_void, *const NdiVideoFrameV2);

    pub fn check_runtime_available() -> bool {
        locate_ndi_runtime_dll().is_some()
    }

    unsafe fn resolve_proc<T: Copy>(module: HMODULE, symbol: PCSTR, label: &str) -> Result<T, String> {
        let proc = GetProcAddress(module, symbol)
            .ok_or_else(|| format!("NDI runtime missing required export: {}", label))?;
        Ok(std::mem::transmute_copy(&proc))
    }

    /// Live NDI sender bound to a dynamically loaded `Processing.NDI.Lib.x64.dll`.
    pub struct NdiSender {
        module: HMODULE,
        fn_destroy: FnNdiDestroy,
        fn_send_destroy: FnNdiSendDestroy,
        fn_send_video_v2: FnNdiSendVideoV2,
        send_instance: *mut c_void,
        sender_name: String,
        staging: Option<(ID3D11Texture2D, u32, u32)>,
        frame_buf: Vec<u8>,
    }

    impl NdiSender {
        pub fn new(raw_sender_name: &str) -> Result<Self, String> {
            let dll_path = locate_ndi_runtime_dll().ok_or_else(|| {
                "NDI runtime DLL (Processing.NDI.Lib.x64.dll) was not found".to_string()
            })?;
            let wide_path: Vec<u16> = OsStr::new(dll_path.as_os_str())
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();

            let module = unsafe { LoadLibraryW(PCWSTR(wide_path.as_ptr())) }
                .map_err(|e| format!("NDI LoadLibraryW failed: {}", e))?;

            let init_res = (|| -> Result<Self, String> {
                let fn_init: FnNdiInitialize =
                    unsafe { resolve_proc(module, s!("NDIlib_initialize"), "NDIlib_initialize")? };
                let fn_destroy: FnNdiDestroy =
                    unsafe { resolve_proc(module, s!("NDIlib_destroy"), "NDIlib_destroy")? };
                let fn_send_create: FnNdiSendCreate = unsafe {
                    resolve_proc(module, s!("NDIlib_send_create"), "NDIlib_send_create")?
                };
                let fn_send_destroy: FnNdiSendDestroy = unsafe {
                    resolve_proc(module, s!("NDIlib_send_destroy"), "NDIlib_send_destroy")?
                };
                let fn_send_video_v2: FnNdiSendVideoV2 = unsafe {
                    resolve_proc(
                        module,
                        s!("NDIlib_send_send_video_v2"),
                        "NDIlib_send_send_video_v2",
                    )?
                };

                if !unsafe { fn_init() } {
                    return Err("NDIlib_initialize returned false".to_string());
                }

                let sender_name = sanitize_sender_name(raw_sender_name, "VJexa Output");
                let c_name = CString::new(sender_name.as_str())
                    .map_err(|_| "NDI sender name contains an interior null byte".to_string())?;
                let settings = NdiSendCreateSettings {
                    p_ndi_name: c_name.as_ptr(),
                    p_groups: ptr::null(),
                    clock_video: false,
                    clock_audio: false,
                };
                let send_instance = unsafe { fn_send_create(&settings) };
                if send_instance.is_null() {
                    unsafe { fn_destroy() };
                    return Err("NDIlib_send_create returned null instance".to_string());
                }

                Ok(Self {
                    module,
                    fn_destroy,
                    fn_send_destroy,
                    fn_send_video_v2,
                    send_instance,
                    sender_name,
                    staging: None,
                    frame_buf: Vec::new(),
                })
            })();

            if init_res.is_err() {
                unsafe {
                    let _ = FreeLibrary(module);
                }
            }
            init_res
        }

        pub fn matches_name(&self, sender_name: &str) -> bool {
            self.sender_name == sanitize_sender_name(sender_name, "VJexa Output")
        }

        pub fn release_gpu_resources(&mut self) {
            self.staging = None;
        }

        /// Copies the composited BGRA8 backbuffer into a reusable staging surface and
        /// submits it to `NDIlib_send_send_video_v2`.
        pub fn publish_texture(
            &mut self,
            device: &ID3D11Device,
            context: &ID3D11DeviceContext,
            source: &ID3D11Texture2D,
            width: u32,
            height: u32,
        ) -> Result<(), String> {
            if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
                return Err(format!("NDI staging invalid dimensions: {}x{}", width, height));
            }
            let w = width;
            let h = height;
            let needs_staging = match self.staging.as_ref() {
                Some((_, sw, sh)) => *sw != w || *sh != h,
                None => true,
            };
            if needs_staging {
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: w,
                    Height: h,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    Usage: D3D11_USAGE_STAGING,
                    BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    MiscFlags: 0,
                };
                let mut tex_opt: Option<ID3D11Texture2D> = None;
                unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex_opt)) }
                    .map_err(|e| format!("NDI staging CreateTexture2D failed: {}", e))?;
                let tex = tex_opt.ok_or_else(|| "NDI staging texture was None".to_string())?;
                self.staging = Some((tex, w, h));
            }
            let Some((staging_tex, _, _)) = self.staging.as_ref() else {
                return Ok(());
            };
            let staging_res: ID3D11Resource = staging_tex
                .cast()
                .map_err(|e| format!("NDI staging resource cast failed: {}", e))?;
            let row_bytes = (w as usize).saturating_mul(4);
            let total_bytes = row_bytes.saturating_mul(h as usize);
            if self.frame_buf.len() != total_bytes {
                self.frame_buf.resize(total_bytes, 0);
            }

            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            unsafe {
                context.CopyResource(staging_tex, source);
                context
                    .Map(&staging_res, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                    .map_err(|e| format!("NDI staging Map failed: {}", e))?;
                if mapped.pData.is_null() {
                    context.Unmap(&staging_res, 0);
                    return Err("NDI staging mapped pointer was null".to_string());
                }
                let src_pitch = mapped.RowPitch as usize;
                if src_pitch < row_bytes {
                    context.Unmap(&staging_res, 0);
                    return Err(format!(
                        "NDI staging RowPitch ({}) smaller than row bytes ({})",
                        src_pitch, row_bytes
                    ));
                }
                let src_base = mapped.pData as *const u8;
                for row in 0..(h as usize) {
                    ptr::copy_nonoverlapping(
                        src_base.add(row * src_pitch),
                        self.frame_buf.as_mut_ptr().add(row * row_bytes),
                        row_bytes,
                    );
                }
                context.Unmap(&staging_res, 0);
            }

            let frame = NdiVideoFrameV2 {
                xres: w as i32,
                yres: h as i32,
                fourcc: NDI_FOURCC_BGRA,
                frame_rate_n: 60,
                frame_rate_d: 1,
                picture_aspect_ratio: 0.0,
                frame_format_type: NDI_FRAME_FORMAT_PROGRESSIVE,
                timecode: NDI_SEND_TIMECODE_SYNTHESIZE,
                p_data: self.frame_buf.as_ptr(),
                line_stride_in_bytes: row_bytes as i32,
                p_metadata: ptr::null(),
                timestamp: 0,
            };
            unsafe {
                (self.fn_send_video_v2)(self.send_instance, &frame);
            }
            Ok(())
        }
    }

    impl Drop for NdiSender {
        fn drop(&mut self) {
            self.staging = None;
            unsafe {
                if !self.send_instance.is_null() {
                    (self.fn_send_destroy)(self.send_instance);
                    self.send_instance = ptr::null_mut();
                }
                (self.fn_destroy)();
                let _ = FreeLibrary(self.module);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_disabled_and_names_are_sanitized() {
        let cfg = ExternalVideoIoConfig::default();
        assert!(!cfg.spout_sender_enabled);
        assert!(!cfg.ndi_sender_enabled);
        assert_eq!(sanitize_sender_name("   \n\t ", "Fallback"), "Fallback");
        assert_eq!(sanitize_sender_name("Stage\0 Main ", "Fallback"), "Stage Main");
        assert_eq!(sanitize_sender_name(&"A".repeat(100), "Fallback").len(), 64);
        assert_eq!(sanitize_sender_name("  Café\r\nMain  ", "Fallback"), "CaféMain");
    }

    #[test]
    fn status_is_honest_when_features_disabled_or_inactive() {
        let st = query_external_io_status(&ExternalVideoIoConfig::default());
        assert!(!st.spout_active);
        assert!(!st.ndi_active);
        assert!(st.spout_error.is_none());
        assert!(st.ndi_error.is_none());
        assert_eq!(st.spout_sender_name, "VJexa Output");

        // Even if the user requests both senders and runtime claims active,
        // disabled compile-time features must strictly report inactive + honest errors.
        let enabled_cfg = ExternalVideoIoConfig {
            spout_sender_enabled: true,
            spout_sender_name: "Main\0Stage".to_string(),
            ndi_sender_enabled: true,
            ndi_sender_name: "   ".to_string(),
        };
        let fake_runtime = ExternalVideoIoRuntimeState {
            spout_active: true,
            spout_error: None,
            ndi_active: true,
            ndi_error: None,
        };
        let live = query_external_io_status_with_runtime(&enabled_cfg, &fake_runtime);
        assert_eq!(live.spout_sender_name, "MainStage");
        assert_eq!(live.ndi_sender_name, "VJexa Output");
        if !is_spout_compiled() {
            assert!(!live.spout_active);
            assert!(live.spout_error.is_some());
        }
        if !is_ndi_compiled() || !live.ndi_runtime_found {
            assert!(!live.ndi_active);
            assert!(live.ndi_error.is_some());
        }
    }

    #[test]
    fn missing_ndi_dll_lookup_returns_none_cleanly() {
        let nonexistent = Path::new("/nonexistent_vjexa_ndi_runtime_dir_a");
        let nonexistent_b = Path::new("/nonexistent_vjexa_ndi_runtime_dir_b");
        let found = find_ndi_dll_in_dirs([nonexistent, nonexistent_b], "Processing.NDI.Lib.x64.dll");
        assert!(found.is_none());
    }

    #[test]
    fn spout_abi_and_registry_table_work_correctly() {
        assert_eq!(std::mem::size_of::<SpoutSharedTextureInfo>(), SPOUT_SHARED_INFO_BYTES);
        assert_eq!(NDI_FOURCC_BGRA, u32::from_le_bytes(*b"BGRA"));
        assert_eq!(NDI_SEND_TIMECODE_SYNTHESIZE, i64::MAX);

        let mut table = vec![0u8; SPOUT_SENDER_NAMES_MAP_BYTES];
        assert!(spout_registry_insert(&mut table, "VJexa Output"));
        // Duplicate insert is idempotent
        assert!(spout_registry_insert(&mut table, "VJexa Output"));
        assert!(spout_registry_insert(&mut table, "Stage 2"));
        assert_eq!(&table[..12], b"VJexa Output");
        assert_eq!(&table[SPOUT_SENDER_NAME_LENGTH..SPOUT_SENDER_NAME_LENGTH + 7], b"Stage 2");
        assert!(spout_registry_remove(&mut table, "VJexa Output"));
        assert_eq!(table[0], 0);
        assert!(!spout_registry_remove(&mut table, "VJexa Output"));
    }

    #[test]
    fn sender_name_strips_path_separators_and_ndi_lookup_ignores_relative_dirs() {
        assert_eq!(
            sanitize_sender_name(r"Global\My/Sender", "VJexa Output"),
            "GlobalMySender"
        );
        assert_eq!(sanitize_sender_name(r"\\//", "VJexa Output"), "VJexa Output");
        let rel = Path::new("relative/ndi/dir");
        assert!(find_ndi_dll_in_dirs([rel], "Processing.NDI.Lib.x64.dll").is_none());
    }
}
