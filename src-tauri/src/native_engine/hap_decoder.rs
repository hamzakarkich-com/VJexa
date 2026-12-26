//! Pure-Rust HAP / HAP Alpha / HAP Q container demuxer, section parser,
//! Snappy decompressor, and YCoCg HLSL shader for direct GPU BC1/BC3 playback.
//!
//! Zero `unsafe` code and zero C/FFI dependencies. All D3D11 resource creation
//! and `Map`/`Unmap` block uploads live exclusively in `d3d11_backend.rs`.

use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

/// Hard safety cap for a single decoded HAP texture plane (128 MiB).
pub const MAX_HAP_TEXTURE_BYTES: usize = 128 * 1024 * 1024;
/// Hard safety cap for a single compressed HAP packet read from disk (128 MiB).
pub const MAX_HAP_PACKET_BYTES: usize = 128 * 1024 * 1024;
/// Hard safety cap for an in-memory MOV `moov` metadata atom (64 MiB).
pub const MAX_MOV_MOOV_BYTES: usize = 64 * 1024 * 1024;
/// Hard safety cap for indexed frames in a single HAP stream (~4.6h at 60fps).
pub const MAX_HAP_INDEX_SAMPLES: usize = 1_000_000;
/// Hard safety cap for chunks inside a single Complex (`0xC0`) HAP frame.
pub const MAX_HAP_COMPLEX_CHUNKS: usize = 4096;

/// HAP top-level texture compression format flags (per official HAP spec).
pub const HAP_SECTION_RGB_DXT1: u8 = 0x0B;
pub const HAP_SECTION_RGBA_DXT5: u8 = 0x0E;
pub const HAP_SECTION_YCOCG_DXT5: u8 = 0x0F;
pub const HAP_SECTION_A_RGTC1: u8 = 0x01;
pub const HAP_SECTION_COMPRESSOR_NONE: u8 = 0xA0;
pub const HAP_SECTION_COMPRESSOR_SNAPPY: u8 = 0xB0;
pub const HAP_SECTION_COMPRESSOR_COMPLEX: u8 = 0xC0;
pub const HAP_SECTION_MULTIPLE_IMAGES: u8 = 0x0D;

/// Decode-instruction sub-section types inside a `0xC0` Complex HAP frame.
pub const HAP_SECTION_DECODE_INSTRUCTIONS_CONTAINER: u8 = 0x01;
pub const HAP_SECTION_CHUNK_SECOND_STAGE_COMPRESSOR_TABLE: u8 = 0x02;
pub const HAP_SECTION_CHUNK_SIZE_TABLE: u8 = 0x03;
pub const HAP_SECTION_CHUNK_OFFSET_TABLE: u8 = 0x04;

/// FourCC identifiers for supported single-plane HAP codecs.
pub const FOURCC_HAP_RGB: [u8; 4] = *b"Hap1";
pub const FOURCC_HAP_ALPHA: [u8; 4] = *b"Hap5";
pub const FOURCC_HAP_Q: [u8; 4] = *b"HapY";

/// HLSL Pixel Shader decoding scaled YCoCg DXT5 (`DXGI_FORMAT_BC3_UNORM`) directly
/// on the GPU with full `LayerEffects` support and premultiplied-alpha output
/// matching VJexa's `normal`, `screen`, `add`, and `multiply` D3D11 blend states.
pub const HAP_YCOCG_PS_HLSL: &str = r#"
Texture2D<float4> tex_ycocg : register(t0);
SamplerState      samp      : register(s0);

cbuffer LayerEffects : register(b0) {
    float opacity;
    float brightness;
    float contrast;
    float saturation;
    float invert_flag;
    float hue_shift_rad;
    float vignette;
    float rgb_split;
};

float3 decode_hap_ycocg(float4 s) {
    float scale = (s.b * (255.0 / 8.0)) + 1.0;
    float co = (s.r - (128.0 / 255.0)) / scale;
    float cg = (s.g - (128.0 / 255.0)) / scale;
    float y = s.a;
    return float3(y + co - cg, y + cg, y - co - cg);
}

float3 apply_hue_shift(float3 color, float angle) {
    float cos_a = cos(angle);
    float sin_a = sin(angle);
    float3 k = float3(0.57735027, 0.57735027, 0.57735027);
    return color * cos_a + cross(k, color) * sin_a + k * dot(k, color) * (1.0 - cos_a);
}

float4 main(float4 pos : SV_POSITION, float2 uv : TEXCOORD0) : SV_TARGET {
    float3 rgb = decode_hap_ycocg(tex_ycocg.Sample(samp, uv));
    if (rgb_split > 0.0001) {
        float2 d = float2(rgb_split, 0.0);
        rgb.r = decode_hap_ycocg(tex_ycocg.Sample(samp, saturate(uv + d))).r;
        rgb.b = decode_hap_ycocg(tex_ycocg.Sample(samp, saturate(uv - d))).b;
    }
    rgb *= brightness;
    rgb = (rgb - 0.5) * contrast + 0.5;
    float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
    rgb = lerp(float3(luma, luma, luma), rgb, saturation);
    if (abs(hue_shift_rad) > 0.0001) {
        rgb = apply_hue_shift(rgb, hue_shift_rad);
    }
    rgb = lerp(rgb, 1.0 - rgb, invert_flag);
    if (vignette > 0.0001) {
        float dist = length((uv - 0.5) * 2.0);
        float vig = 1.0 - saturate(vignette) * smoothstep(0.4, 1.414, dist);
        rgb *= vig;
    }
    float a = saturate(opacity);
    return float4(saturate(rgb) * a, a);
}
"#;

/// High-level HAP variant mapped directly to DXGI block-compressed formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HapVariant {
    /// DXT1 (`BC1_UNORM`) — opaque RGB, 8 bytes per 4×4 block.
    HapRgb,
    /// DXT5 (`BC3_UNORM`) — RGBA with alpha, 16 bytes per 4×4 block.
    HapAlpha,
    /// DXT5 YCoCg (`BC3_UNORM`) — high-quality perceptual color, decoded in HLSL.
    HapQ,
}

impl HapVariant {
    /// Exact DXGI format name for D3D11 texture creation.
    pub fn dxgi_format_name(self) -> &'static str {
        match self {
            Self::HapRgb => "DXGI_FORMAT_BC1_UNORM",
            Self::HapAlpha | Self::HapQ => "DXGI_FORMAT_BC3_UNORM",
        }
    }

    pub fn fourcc(self) -> [u8; 4] {
        match self {
            Self::HapRgb => FOURCC_HAP_RGB,
            Self::HapAlpha => FOURCC_HAP_ALPHA,
            Self::HapQ => FOURCC_HAP_Q,
        }
    }

    pub fn from_fourcc(fourcc: [u8; 4]) -> Option<Self> {
        match fourcc {
            FOURCC_HAP_RGB => Some(Self::HapRgb),
            FOURCC_HAP_ALPHA => Some(Self::HapAlpha),
            FOURCC_HAP_Q => Some(Self::HapQ),
            _ => None,
        }
    }

    pub fn bytes_per_block(self) -> usize {
        match self {
            Self::HapRgb => 8,
            Self::HapAlpha | Self::HapQ => 16,
        }
    }

    pub fn has_alpha(self) -> bool {
        matches!(self, Self::HapAlpha)
    }

    pub fn is_ycocg(self) -> bool {
        matches!(self, Self::HapQ)
    }

    pub fn codec_label(self) -> &'static str {
        match self {
            Self::HapRgb => "hap",
            Self::HapAlpha => "hap_alpha",
            Self::HapQ => "hap_q",
        }
    }
}

/// Supported container formats for pure-Rust HAP packet demuxing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HapContainerFormat {
    Mov,
    Avi,
}

/// Compression mode stored in the upper nibble of a HAP section type byte.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HapCompressor {
    None,
    Snappy,
    Complex,
}

/// Parsed HAP frame section slice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HapSection<'a> {
    pub variant: Option<HapVariant>,
    pub compressor: HapCompressor,
    pub raw_type: u8,
    pub header_len: usize,
    pub total_len: usize,
    pub payload: &'a [u8],
}

/// Validated, decompressed BC1/BC3 block buffer ready for direct D3D11 GPU upload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedHapFrame {
    pub variant: HapVariant,
    pub width: u32,
    pub height: u32,
    pub row_pitch: usize,
    pub block_rows: usize,
    pub data: Vec<u8>,
}

/// Errors produced by the HAP demuxer, parser, or Snappy decompressor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HapError {
    TruncatedHeader,
    InvalidSectionSize,
    UnsupportedSectionType(u8),
    UnsupportedCompressor(u8),
    InvalidComplexInstructions,
    OutputTooLarge,
    SizeMismatch { expected: usize, actual: usize },
    CorruptSnappyStream,
    UnsupportedContainer,
    NoHapVideoTrack,
    InvalidContainer(String),
    IoError(String),
    EndOfStream,
}

impl std::fmt::Display for HapError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TruncatedHeader => write!(f, "Truncated HAP section header"),
            Self::InvalidSectionSize => write!(f, "Invalid HAP section size"),
            Self::UnsupportedSectionType(t) => {
                write!(f, "Unsupported HAP section type: 0x{:02X}", t)
            }
            Self::UnsupportedCompressor(c) => {
                write!(f, "Unsupported HAP chunk compressor: 0x{:02X}", c)
            }
            Self::InvalidComplexInstructions => {
                write!(f, "Invalid HAP complex decode instructions")
            }
            Self::OutputTooLarge => write!(f, "HAP output exceeds safety cap"),
            Self::SizeMismatch { expected, actual } => {
                write!(
                    f,
                    "HAP block buffer size mismatch (expected {}, got {})",
                    expected, actual
                )
            }
            Self::CorruptSnappyStream => write!(f, "Corrupt HAP Snappy stream"),
            Self::UnsupportedContainer => write!(f, "Unsupported container for native HAP demux"),
            Self::NoHapVideoTrack => write!(f, "No supported single-plane HAP video track found"),
            Self::InvalidContainer(msg) => write!(f, "Invalid HAP container: {}", msg),
            Self::IoError(msg) => write!(f, "HAP I/O error: {}", msg),
            Self::EndOfStream => write!(f, "End of HAP stream"),
        }
    }
}

impl std::error::Error for HapError {}

/// Returns `true` when the file extension can contain a demuxable HAP stream.
pub fn is_hap_file_candidate(path: &str) -> bool {
    let lower = path.trim().to_ascii_lowercase();
    lower.ends_with(".mov") || lower.ends_with(".qt") || lower.ends_with(".avi")
}

/// Aligns a dimension upward to a multiple of 4 (minimum 4) for D3D11 FL11 BC1/BC3 textures.
pub fn align_to_block_dim(dim: u32) -> u32 {
    if dim == 0 {
        return 4;
    }
    ((dim.saturating_add(3)) / 4).saturating_mul(4).max(4)
}

/// Returns `(row_pitch_bytes, block_rows, total_bytes)` for a BC1/BC3 texture.
pub fn hap_texture_block_layout(width: u32, height: u32, variant: HapVariant) -> (usize, usize, usize) {
    let blocks_x = ((width as usize).saturating_add(3)) / 4;
    let blocks_y = ((height as usize).saturating_add(3)) / 4;
    let row_pitch = blocks_x.saturating_mul(variant.bytes_per_block());
    let total_bytes = row_pitch.saturating_mul(blocks_y);
    (row_pitch, blocks_y, total_bytes)
}

/// Computes the tightly packed byte size and row pitch for a BC1/BC3 texture.
pub fn hap_texture_layout(width: u32, height: u32, variant: HapVariant) -> (usize, usize) {
    let (row_pitch, _, total_bytes) = hap_texture_block_layout(width, height, variant);
    (row_pitch, total_bytes)
}

/// Classifies the lower nibble of a HAP section byte into a `HapVariant`.
pub fn variant_from_section_byte(byte: u8) -> Option<HapVariant> {
    match byte & 0x0F {
        HAP_SECTION_RGB_DXT1 => Some(HapVariant::HapRgb),
        HAP_SECTION_RGBA_DXT5 => Some(HapVariant::HapAlpha),
        HAP_SECTION_YCOCG_DXT5 => Some(HapVariant::HapQ),
        _ => None,
    }
}

/// Parses a single HAP section header (4-byte standard or 8-byte extended).
pub fn parse_hap_section(data: &[u8]) -> Result<HapSection<'_>, HapError> {
    if data.len() < 4 {
        return Err(HapError::TruncatedHeader);
    }
    let raw_len = u32::from_le_bytes([data[0], data[1], data[2], 0]) as usize;
    let raw_type = data[3];
    let (header_len, payload_len) = if raw_len == 0 {
        if data.len() < 8 {
            return Err(HapError::TruncatedHeader);
        }
        let ext = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
        (8usize, ext)
    } else {
        (4usize, raw_len)
    };
    let end = header_len
        .checked_add(payload_len)
        .ok_or(HapError::InvalidSectionSize)?;
    if end > data.len() || payload_len > MAX_HAP_TEXTURE_BYTES {
        return Err(HapError::InvalidSectionSize);
    }
    let compressor = match raw_type & 0xF0 {
        HAP_SECTION_COMPRESSOR_NONE => HapCompressor::None,
        HAP_SECTION_COMPRESSOR_SNAPPY => HapCompressor::Snappy,
        HAP_SECTION_COMPRESSOR_COMPLEX => HapCompressor::Complex,
        0 => HapCompressor::None,
        _ => return Err(HapError::UnsupportedSectionType(raw_type)),
    };
    Ok(HapSection {
        variant: variant_from_section_byte(raw_type),
        compressor,
        raw_type,
        header_len,
        total_len: end,
        payload: &data[header_len..end],
    })
}

/// Parses a sequence of back-to-back HAP sections covering all of `data`.
pub fn parse_hap_sections(data: &[u8]) -> Result<Vec<HapSection<'_>>, HapError> {
    let mut sections = Vec::new();
    let mut offset = 0usize;
    while offset < data.len() {
        let section = parse_hap_section(&data[offset..])?;
        if section.total_len == 0 {
            return Err(HapError::InvalidSectionSize);
        }
        offset = offset
            .checked_add(section.total_len)
            .ok_or(HapError::InvalidSectionSize)?;
        sections.push(section);
    }
    if sections.is_empty() {
        return Err(HapError::TruncatedHeader);
    }
    Ok(sections)
}

/// Premultiplied-alpha contract matching VJexa's D3D11 blend states (`normal`, `screen`, `add`, `multiply`).
pub fn premultiply_alpha_required_for_blend(blend_mode: &str, variant: HapVariant) -> bool {
    if !variant.has_alpha() {
        return false;
    }
    matches!(
        blend_mode.trim().to_ascii_lowercase().as_str(),
        "normal" | "screen" | "add" | "multiply"
    )
}

/// Decodes a single-plane HAP packet (`None`, `Snappy`, or `Complex` chunked Snappy/None)
/// directly into tightly packed DXGI BC1/BC3 blocks with zero CPU RGBA expansion.
pub fn decode_hap_frame(packet: &[u8], width: u32, height: u32) -> Result<DecodedHapFrame, HapError> {
    let mut data = Vec::new();
    let variant = decode_hap_frame_into(packet, width, height, &mut data)?;
    let (row_pitch, block_rows, _) = hap_texture_block_layout(width, height, variant);
    Ok(DecodedHapFrame {
        variant,
        width,
        height,
        row_pitch,
        block_rows,
        data,
    })
}

/// Decodes a single-plane HAP packet into a reusable caller-owned byte buffer.
pub fn decode_hap_frame_into(
    packet: &[u8],
    width: u32,
    height: u32,
    dst: &mut Vec<u8>,
) -> Result<HapVariant, HapError> {
    if width == 0 || height == 0 {
        return Err(HapError::InvalidSectionSize);
    }
    let section = parse_hap_section(packet)?;
    if section.raw_type & 0x0F == HAP_SECTION_MULTIPLE_IMAGES
        || section.raw_type == HAP_SECTION_A_RGTC1
    {
        return Err(HapError::UnsupportedSectionType(section.raw_type));
    }
    let variant = section
        .variant
        .ok_or(HapError::UnsupportedSectionType(section.raw_type))?;
    let (_, _, expected_bytes) = hap_texture_block_layout(width, height, variant);
    if expected_bytes == 0 || expected_bytes > MAX_HAP_TEXTURE_BYTES {
        return Err(HapError::OutputTooLarge);
    }

    match section.compressor {
        HapCompressor::None => {
            if section.payload.len() != expected_bytes {
                return Err(HapError::SizeMismatch {
                    expected: expected_bytes,
                    actual: section.payload.len(),
                });
            }
            dst.clear();
            dst.extend_from_slice(section.payload);
            Ok(variant)
        }
        HapCompressor::Snappy => {
            let decoded = decompress_snappy(section.payload, expected_bytes)?;
            if decoded.len() != expected_bytes {
                return Err(HapError::SizeMismatch {
                    expected: expected_bytes,
                    actual: decoded.len(),
                });
            }
            *dst = decoded;
            Ok(variant)
        }
        HapCompressor::Complex => {
            decode_complex_payload(section.payload, expected_bytes, dst)?;
            Ok(variant)
        }
    }
}

fn decode_complex_payload(
    payload: &[u8],
    expected_bytes: usize,
    dst: &mut Vec<u8>,
) -> Result<(), HapError> {
    let instructions = parse_hap_section(payload)?;
    if instructions.raw_type != HAP_SECTION_DECODE_INSTRUCTIONS_CONTAINER {
        return Err(HapError::InvalidComplexInstructions);
    }
    let chunk_data = &payload[instructions.total_len..];
    let sub_sections = parse_hap_sections(instructions.payload)?;

    let mut compressors: Option<&[u8]> = None;
    let mut chunk_sizes: Option<Vec<usize>> = None;
    let mut chunk_offsets: Option<Vec<usize>> = None;

    for sub in sub_sections {
        match sub.raw_type {
            HAP_SECTION_CHUNK_SECOND_STAGE_COMPRESSOR_TABLE => {
                compressors = Some(sub.payload);
            }
            HAP_SECTION_CHUNK_SIZE_TABLE => {
                if sub.payload.len() % 4 != 0 {
                    return Err(HapError::InvalidComplexInstructions);
                }
                let mut sizes = Vec::with_capacity(sub.payload.len() / 4);
                for bytes in sub.payload.chunks_exact(4) {
                    sizes.push(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize);
                }
                chunk_sizes = Some(sizes);
            }
            HAP_SECTION_CHUNK_OFFSET_TABLE => {
                if sub.payload.len() % 4 != 0 {
                    return Err(HapError::InvalidComplexInstructions);
                }
                let mut offsets = Vec::with_capacity(sub.payload.len() / 4);
                for bytes in sub.payload.chunks_exact(4) {
                    offsets.push(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize);
                }
                chunk_offsets = Some(offsets);
            }
            _ => {
                // Unknown instruction sub-sections are rejected so malformed frames fall back safely.
                return Err(HapError::InvalidComplexInstructions);
            }
        }
    }

    let comp_table = compressors.ok_or(HapError::InvalidComplexInstructions)?;
    let size_table = chunk_sizes.ok_or(HapError::InvalidComplexInstructions)?;
    if comp_table.is_empty()
        || comp_table.len() > MAX_HAP_COMPLEX_CHUNKS
        || comp_table.len() != size_table.len()
    {
        return Err(HapError::InvalidComplexInstructions);
    }
    if let Some(offsets) = chunk_offsets.as_ref() {
        if offsets.len() != comp_table.len() {
            return Err(HapError::InvalidComplexInstructions);
        }
    }

    dst.clear();
    dst.reserve(expected_bytes);
    let mut sequential_cursor = 0usize;

    for idx in 0..comp_table.len() {
        let comp = comp_table[idx];
        let size = size_table[idx];
        let start = if let Some(offsets) = chunk_offsets.as_ref() {
            offsets[idx]
        } else {
            let s = sequential_cursor;
            sequential_cursor = sequential_cursor
                .checked_add(size)
                .ok_or(HapError::InvalidSectionSize)?;
            s
        };
        let end = start.checked_add(size).ok_or(HapError::InvalidSectionSize)?;
        if end > chunk_data.len() {
            return Err(HapError::InvalidSectionSize);
        }
        let chunk_src = &chunk_data[start..end];
        let remaining = expected_bytes
            .checked_sub(dst.len())
            .ok_or(HapError::OutputTooLarge)?;

        match comp {
            HAP_SECTION_COMPRESSOR_NONE => {
                if chunk_src.len() > remaining {
                    return Err(HapError::OutputTooLarge);
                }
                dst.extend_from_slice(chunk_src);
            }
            HAP_SECTION_COMPRESSOR_SNAPPY => {
                let decoded = decompress_snappy(chunk_src, remaining)?;
                dst.extend_from_slice(&decoded);
            }
            other => return Err(HapError::UnsupportedCompressor(other)),
        }
    }

    if dst.len() != expected_bytes {
        return Err(HapError::SizeMismatch {
            expected: expected_bytes,
            actual: dst.len(),
        });
    }
    Ok(())
}

/// Bounds-checked pure-Rust Snappy block decompressor (no `unsafe`).
pub fn decompress_snappy(src: &[u8], max_output_bytes: usize) -> Result<Vec<u8>, HapError> {
    let cap_limit = max_output_bytes.min(MAX_HAP_TEXTURE_BYTES);
    let mut pos = 0usize;
    let mut expected_len = 0usize;
    let mut shift = 0u32;

    loop {
        if pos >= src.len() || shift >= 35 {
            return Err(HapError::CorruptSnappyStream);
        }
        let b = src[pos];
        pos += 1;
        expected_len = expected_len
            .checked_add(((b & 0x7F) as usize) << shift)
            .ok_or(HapError::OutputTooLarge)?;
        if (b & 0x80) == 0 {
            break;
        }
        shift += 7;
    }
    if expected_len > cap_limit {
        return Err(HapError::OutputTooLarge);
    }

    let mut out = Vec::with_capacity(expected_len);
    while pos < src.len() {
        let tag = src[pos];
        pos += 1;
        match tag & 0x03 {
            // Literal
            0 => {
                let mut len = ((tag >> 2) as usize) + 1;
                if len > 60 {
                    let extra_bytes = len - 60;
                    if pos + extra_bytes > src.len() {
                        return Err(HapError::CorruptSnappyStream);
                    }
                    len = 0;
                    for i in 0..extra_bytes {
                        len |= (src[pos + i] as usize) << (i * 8);
                    }
                    len = len.checked_add(1).ok_or(HapError::CorruptSnappyStream)?;
                    pos += extra_bytes;
                }
                if pos.checked_add(len).is_none_or(|e| e > src.len())
                    || out.len().checked_add(len).is_none_or(|e| e > expected_len)
                {
                    return Err(HapError::CorruptSnappyStream);
                }
                out.extend_from_slice(&src[pos..pos + len]);
                pos += len;
            }
            // Copy with 1-byte offset
            1 => {
                if pos >= src.len() {
                    return Err(HapError::CorruptSnappyStream);
                }
                let len = (((tag >> 2) & 0x07) as usize) + 4;
                let offset = (((tag as usize) >> 5) << 8) | (src[pos] as usize);
                pos += 1;
                copy_backref(&mut out, offset, len, expected_len)?;
            }
            // Copy with 2-byte offset
            2 => {
                if pos + 2 > src.len() {
                    return Err(HapError::CorruptSnappyStream);
                }
                let len = ((tag >> 2) as usize) + 1;
                let offset = u16::from_le_bytes([src[pos], src[pos + 1]]) as usize;
                pos += 2;
                copy_backref(&mut out, offset, len, expected_len)?;
            }
            // Copy with 4-byte offset
            _ => {
                if pos + 4 > src.len() {
                    return Err(HapError::CorruptSnappyStream);
                }
                let len = ((tag >> 2) as usize) + 1;
                let offset = u32::from_le_bytes([
                    src[pos],
                    src[pos + 1],
                    src[pos + 2],
                    src[pos + 3],
                ]) as usize;
                pos += 4;
                copy_backref(&mut out, offset, len, expected_len)?;
            }
        }
    }

    if out.len() != expected_len {
        return Err(HapError::CorruptSnappyStream);
    }
    Ok(out)
}

fn copy_backref(
    out: &mut Vec<u8>,
    offset: usize,
    len: usize,
    expected_len: usize,
) -> Result<(), HapError> {
    if offset == 0
        || offset > out.len()
        || out.len().checked_add(len).is_none_or(|e| e > expected_len)
    {
        return Err(HapError::CorruptSnappyStream);
    }
    for _ in 0..len {
        let b = out[out.len() - offset];
        out.push(b);
    }
    Ok(())
}

/// Single compressed HAP packet entry inside a MOV or AVI container.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HapSampleEntry {
    pub offset: u64,
    pub size: u32,
    pub pts_us: u64,
    pub duration_us: u64,
}

/// Indexed single-plane HAP stream metadata parsed without loading frame payloads.
#[derive(Debug, Clone, PartialEq)]
pub struct HapStreamIndex {
    pub container: HapContainerFormat,
    pub variant: HapVariant,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_ms: u64,
    pub samples: Vec<HapSampleEntry>,
}

impl HapStreamIndex {
    /// Finds the sample index whose timestamp is closest to (at or before) `target_ms`.
    pub fn sample_index_for_ms(&self, target_ms: u64) -> usize {
        if self.samples.is_empty() {
            return 0;
        }
        let target_us = target_ms.saturating_mul(1000);
        match self.samples.binary_search_by_key(&target_us, |s| s.pts_us) {
            Ok(idx) => idx,
            Err(0) => 0,
            Err(insert) => insert.saturating_sub(1).min(self.samples.len() - 1),
        }
    }
}

/// Streaming pure-Rust MOV/AVI HAP packet reader keeping only the small sample index in RAM.
pub struct HapDemuxReader {
    file: BufReader<File>,
    pub index: HapStreamIndex,
    cursor: usize,
    last_packet: Vec<u8>,
}

impl HapDemuxReader {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, HapError> {
        let file = File::open(path).map_err(|e| HapError::IoError(e.to_string()))?;
        let file_len = file
            .metadata()
            .map_err(|e| HapError::IoError(e.to_string()))?
            .len();
        let mut reader = BufReader::new(file);
        let index = probe_and_index_hap_reader(&mut reader, file_len)?;
        Ok(Self {
            file: reader,
            index,
            cursor: 0,
            last_packet: Vec::new(),
        })
    }

    pub fn seek_ms(&mut self, target_ms: u64) -> usize {
        self.cursor = self.index.sample_index_for_ms(target_ms);
        self.cursor
    }

    pub fn seek_start(&mut self) {
        self.cursor = 0;
    }

    pub fn sample_count(&self) -> usize {
        self.index.samples.len()
    }

    /// Reads the compressed HAP packet at `self.cursor` and advances by 1.
    /// Zero-byte AVI repeat frames reuse the last non-empty packet to keep timing intact.
    pub fn next_packet(&mut self, out: &mut Vec<u8>) -> Result<HapSampleEntry, HapError> {
        if self.cursor >= self.index.samples.len() {
            return Err(HapError::EndOfStream);
        }
        let entry = self.index.samples[self.cursor];
        self.cursor += 1;

        if entry.size == 0 {
            if self.last_packet.is_empty() {
                return Err(HapError::InvalidContainer(
                    "Leading zero-byte HAP repeat frame".to_string(),
                ));
            }
            out.clear();
            out.extend_from_slice(&self.last_packet);
            return Ok(entry);
        }

        let sz = entry.size as usize;
        if sz > MAX_HAP_PACKET_BYTES {
            return Err(HapError::OutputTooLarge);
        }
        self.file
            .seek(SeekFrom::Start(entry.offset))
            .map_err(|e| HapError::IoError(e.to_string()))?;
        out.resize(sz, 0);
        self.file
            .read_exact(out)
            .map_err(|e| HapError::IoError(e.to_string()))?;
        // Keep last packet only for AVI repeat frames (avoids extra copy on MOV).
        if self.index.container == HapContainerFormat::Avi {
            self.last_packet.clear();
            self.last_packet.extend_from_slice(out);
        }
        Ok(entry)
    }

    /// Convenience helper: reads the next packet and decodes straight into BC1/BC3 blocks.
    pub fn next_decoded_frame(
        &mut self,
        packet_scratch: &mut Vec<u8>,
        block_dst: &mut Vec<u8>,
    ) -> Result<(HapSampleEntry, HapVariant), HapError> {
        let entry = self.next_packet(packet_scratch)?;
        let variant = decode_hap_frame_into(
            packet_scratch,
            self.index.width,
            self.index.height,
            block_dst,
        )?;
        Ok((entry, variant))
    }
}

/// Inspects a seekable MOV/AVI reader and builds its HAP sample index without loading video data.
pub fn probe_and_index_hap_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
) -> Result<HapStreamIndex, HapError> {
    if file_len < 12 {
        return Err(HapError::UnsupportedContainer);
    }
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| HapError::IoError(e.to_string()))?;
    let mut sniff = [0u8; 12];
    reader
        .read_exact(&mut sniff)
        .map_err(|e| HapError::IoError(e.to_string()))?;
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| HapError::IoError(e.to_string()))?;

    if &sniff[0..4] == b"RIFF" && &sniff[8..12] == b"AVI " {
        index_avi_hap_reader(reader, file_len)
    } else if matches!(
        &sniff[4..8],
        b"ftyp" | b"moov" | b"mdat" | b"free" | b"wide" | b"skip"
    ) {
        index_mov_hap_reader(reader, file_len)
    } else {
        Err(HapError::UnsupportedContainer)
    }
}

/// Parses an in-memory MOV/QuickTime byte buffer (used by unit tests and small probes).
pub fn parse_mov_hap_index(bytes: &[u8]) -> Result<HapStreamIndex, HapError> {
    let mut cursor = io::Cursor::new(bytes);
    index_mov_hap_reader(&mut cursor, bytes.len() as u64)
}

/// Parses an in-memory AVI byte buffer (used by unit tests and small probes).
pub fn parse_avi_hap_index(bytes: &[u8]) -> Result<HapStreamIndex, HapError> {
    let mut cursor = io::Cursor::new(bytes);
    index_avi_hap_reader(&mut cursor, bytes.len() as u64)
}

fn read_be_u16(b: &[u8], off: usize) -> Option<u16> {
    let s = b.get(off..off.checked_add(2)?)?;
    Some(u16::from_be_bytes([s[0], s[1]]))
}

fn read_be_u32(b: &[u8], off: usize) -> Option<u32> {
    let s = b.get(off..off.checked_add(4)?)?;
    Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn read_be_u64(b: &[u8], off: usize) -> Option<u64> {
    let s = b.get(off..off.checked_add(8)?)?;
    Some(u64::from_be_bytes([
        s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
    ]))
}

fn read_le_u32(b: &[u8], off: usize) -> Option<u32> {
    let s = b.get(off..off.checked_add(4)?)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn index_mov_hap_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
) -> Result<HapStreamIndex, HapError> {
    let mut pos = 0u64;
    let mut moov_bytes: Option<Vec<u8>> = None;

    while pos + 8 <= file_len {
        reader
            .seek(SeekFrom::Start(pos))
            .map_err(|e| HapError::IoError(e.to_string()))?;
        let mut hdr = [0u8; 8];
        reader
            .read_exact(&mut hdr)
            .map_err(|e| HapError::IoError(e.to_string()))?;
        let size32 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
        let kind = [hdr[4], hdr[5], hdr[6], hdr[7]];
        let (header_len, atom_size) = if size32 == 1 {
            if pos + 16 > file_len {
                return Err(HapError::InvalidContainer("Truncated 64-bit MOV atom".into()));
            }
            let mut ext = [0u8; 8];
            reader
                .read_exact(&mut ext)
                .map_err(|e| HapError::IoError(e.to_string()))?;
            let sz = u64::from_be_bytes(ext);
            if sz < 16 {
                return Err(HapError::InvalidContainer("Invalid 64-bit MOV atom size".into()));
            }
            (16u64, sz)
        } else if size32 == 0 {
            (8u64, file_len.saturating_sub(pos))
        } else {
            if size32 < 8 {
                return Err(HapError::InvalidContainer("Invalid MOV atom size".into()));
            }
            (8u64, size32)
        };
        let next_pos = pos
            .checked_add(atom_size)
            .ok_or_else(|| HapError::InvalidContainer("MOV atom offset overflow".into()))?;
        if next_pos > file_len {
            return Err(HapError::InvalidContainer("MOV atom extends past EOF".into()));
        }
        if &kind == b"moov" {
            let payload_len = (atom_size - header_len) as usize;
            if payload_len > MAX_MOV_MOOV_BYTES {
                return Err(HapError::OutputTooLarge);
            }
            let mut buf = vec![0u8; payload_len];
            reader
                .read_exact(&mut buf)
                .map_err(|e| HapError::IoError(e.to_string()))?;
            moov_bytes = Some(buf);
            break;
        }
        pos = next_pos;
    }

    let moov = moov_bytes.ok_or_else(|| HapError::InvalidContainer("Missing moov atom".into()))?;
    for (trak_kind, trak_data) in iter_mov_children(&moov) {
        if &trak_kind != b"trak" {
            continue;
        }
        if let Some(index) = parse_mov_trak(trak_data)? {
            return Ok(index);
        }
    }
    Err(HapError::NoHapVideoTrack)
}

fn iter_mov_children(mut data: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = Vec::new();
    while data.len() >= 8 {
        let size32 = u32::from_be_bytes([data[0], data[1], data[2], data[3]]) as usize;
        let kind = [data[4], data[5], data[6], data[7]];
        let (header_len, atom_size) = if size32 == 1 {
            if data.len() < 16 {
                break;
            }
            let sz = match read_be_u64(data, 8).and_then(|v| usize::try_from(v).ok()) {
                Some(v) if v >= 16 => v,
                _ => break,
            };
            (16usize, sz)
        } else if size32 == 0 {
            (8usize, data.len())
        } else if size32 < 8 {
            break;
        } else {
            (8usize, size32)
        };
        if atom_size > data.len() {
            break;
        }
        out.push((kind, &data[header_len..atom_size]));
        data = &data[atom_size..];
    }
    out
}

fn parse_mov_trak(trak: &[u8]) -> Result<Option<HapStreamIndex>, HapError> {
    let Some((_, mdia)) = iter_mov_children(trak).into_iter().find(|(k, _)| k == b"mdia") else {
        return Ok(None);
    };
    let mut timescale = 0u32;
    let mut minf_opt = None;
    for (k, d) in iter_mov_children(mdia) {
        if &k == b"mdhd" {
            if d.len() < 20 {
                continue;
            }
            let version = d[0];
            timescale = if version == 1 {
                read_be_u32(d, 20).unwrap_or(0)
            } else {
                read_be_u32(d, 12).unwrap_or(0)
            };
        } else if &k == b"minf" {
            minf_opt = Some(d);
        }
    }
    let Some(minf) = minf_opt else {
        return Ok(None);
    };
    let Some((_, stbl)) = iter_mov_children(minf).into_iter().find(|(k, _)| k == b"stbl") else {
        return Ok(None);
    };

    let mut stsd: Option<&[u8]> = None;
    let mut stsz: Option<&[u8]> = None;
    let mut stts: Option<&[u8]> = None;
    let mut stsc: Option<&[u8]> = None;
    let mut stco: Option<&[u8]> = None;
    let mut co64: Option<&[u8]> = None;

    for (k, d) in iter_mov_children(stbl) {
        match &k {
            b"stsd" => stsd = Some(d),
            b"stsz" => stsz = Some(d),
            b"stts" => stts = Some(d),
            b"stsc" => stsc = Some(d),
            b"stco" => stco = Some(d),
            b"co64" => co64 = Some(d),
            _ => {}
        }
    }

    let Some(stsd_data) = stsd else {
        return Ok(None);
    };
    let Some((variant, width, height)) = parse_mov_stsd_hap(stsd_data) else {
        return Ok(None);
    };
    if width == 0 || height == 0 {
        return Ok(None);
    }

    let stsz_data = stsz.ok_or_else(|| HapError::InvalidContainer("Missing stsz".into()))?;
    let uniform_size = read_be_u32(stsz_data, 4)
        .ok_or_else(|| HapError::InvalidContainer("Truncated stsz".into()))?;
    let sample_count = read_be_u32(stsz_data, 8)
        .ok_or_else(|| HapError::InvalidContainer("Truncated stsz count".into()))?
        as usize;
    if sample_count == 0 || sample_count > MAX_HAP_INDEX_SAMPLES {
        return Err(HapError::InvalidContainer("Invalid MOV sample count".into()));
    }
    let mut sample_sizes = Vec::with_capacity(sample_count);
    if uniform_size != 0 {
        sample_sizes.resize(sample_count, uniform_size);
    } else {
        for i in 0..sample_count {
            let sz = read_be_u32(stsz_data, 12 + i * 4)
                .ok_or_else(|| HapError::InvalidContainer("Truncated stsz entry".into()))?;
            sample_sizes.push(sz);
        }
    }

    let mut chunk_offsets: Vec<u64> = Vec::new();
    if let Some(d) = co64 {
        let count = read_be_u32(d, 4)
            .ok_or_else(|| HapError::InvalidContainer("Truncated co64".into()))?
            as usize;
        if count > MAX_HAP_INDEX_SAMPLES {
            return Err(HapError::OutputTooLarge);
        }
        chunk_offsets.reserve(count);
        for i in 0..count {
            chunk_offsets.push(
                read_be_u64(d, 8 + i * 8)
                    .ok_or_else(|| HapError::InvalidContainer("Truncated co64 offset".into()))?,
            );
        }
    } else if let Some(d) = stco {
        let count = read_be_u32(d, 4)
            .ok_or_else(|| HapError::InvalidContainer("Truncated stco".into()))?
            as usize;
        if count > MAX_HAP_INDEX_SAMPLES {
            return Err(HapError::OutputTooLarge);
        }
        chunk_offsets.reserve(count);
        for i in 0..count {
            chunk_offsets.push(
                read_be_u32(d, 8 + i * 4)
                    .ok_or_else(|| HapError::InvalidContainer("Truncated stco offset".into()))?
                    as u64,
            );
        }
    } else {
        return Err(HapError::InvalidContainer("Missing stco/co64".into()));
    }
    if chunk_offsets.is_empty() {
        return Err(HapError::InvalidContainer("Empty chunk offset table".into()));
    }

    let stsc_data = stsc.ok_or_else(|| HapError::InvalidContainer("Missing stsc".into()))?;
    let stsc_count = read_be_u32(stsc_data, 4)
        .ok_or_else(|| HapError::InvalidContainer("Truncated stsc".into()))?
        as usize;
    let stsc_bytes_needed = stsc_count
        .checked_mul(12)
        .and_then(|n| n.checked_add(8))
        .ok_or(HapError::OutputTooLarge)?;
    if stsc_count > MAX_HAP_INDEX_SAMPLES || stsc_bytes_needed > stsc_data.len() {
        return Err(HapError::InvalidContainer(
            "Invalid or oversized stsc table".into(),
        ));
    }
    let mut stsc_entries = Vec::with_capacity(stsc_count);
    for i in 0..stsc_count {
        let first_chunk = read_be_u32(stsc_data, 8 + i * 12)
            .ok_or_else(|| HapError::InvalidContainer("Truncated stsc entry".into()))?
            as usize;
        let samples_per_chunk = read_be_u32(stsc_data, 12 + i * 12)
            .ok_or_else(|| HapError::InvalidContainer("Truncated stsc entry".into()))?
            as usize;
        if first_chunk == 0 || samples_per_chunk == 0 {
            return Err(HapError::InvalidContainer("Zero stsc chunk parameter".into()));
        }
        stsc_entries.push((first_chunk, samples_per_chunk));
    }
    if stsc_entries.is_empty() {
        return Err(HapError::InvalidContainer("Empty stsc table".into()));
    }

    // Build per-sample file offsets from stsc + stco/co64 + stsz.
    let mut sample_offsets = Vec::with_capacity(sample_count);
    let mut stsc_idx = 0usize;
    let mut sample_idx = 0usize;
    for (chunk_idx, &chunk_base) in chunk_offsets.iter().enumerate() {
        let chunk_number = chunk_idx + 1; // 1-based in ISO BMFF
        while stsc_idx + 1 < stsc_entries.len() && chunk_number >= stsc_entries[stsc_idx + 1].0 {
            stsc_idx += 1;
        }
        let spc = stsc_entries[stsc_idx].1;
        let mut cursor = chunk_base;
        for _ in 0..spc {
            if sample_idx >= sample_count {
                break;
            }
            sample_offsets.push(cursor);
            cursor = cursor
                .checked_add(sample_sizes[sample_idx] as u64)
                .ok_or_else(|| HapError::InvalidContainer("Sample offset overflow".into()))?;
            sample_idx += 1;
        }
        if sample_idx >= sample_count {
            break;
        }
    }
    if sample_offsets.len() != sample_count {
        return Err(HapError::InvalidContainer(
            "stsc/stco table does not cover all samples".into(),
        ));
    }

    // Build per-sample timestamps from stts.
    let mut sample_durations = vec![0u32; sample_count];
    if let Some(d) = stts {
        let entry_count = read_be_u32(d, 4).unwrap_or(0) as usize;
        let max_entries = d.len().saturating_sub(8) / 8;
        let bounded_entries = entry_count.min(MAX_HAP_INDEX_SAMPLES).min(max_entries);
        let mut cursor = 0usize;
        for i in 0..bounded_entries {
            let Some(cnt) = read_be_u32(d, 8 + i * 8) else {
                break;
            };
            let Some(delta) = read_be_u32(d, 12 + i * 8) else {
                break;
            };
            for _ in 0..cnt {
                if cursor >= sample_count {
                    break;
                }
                sample_durations[cursor] = delta;
                cursor += 1;
            }
            if cursor >= sample_count {
                break;
            }
        }
    }

    let ts = timescale.max(1) as u64;
    let mut total_ticks = 0u64;
    let mut samples = Vec::with_capacity(sample_count);
    for i in 0..sample_count {
        let pts_us = ((total_ticks as u128) * 1_000_000u128 / (ts as u128)) as u64;
        let delta_ticks = sample_durations[i].max(1) as u64;
        let dur_us = (((delta_ticks as u128) * 1_000_000u128) / (ts as u128)).max(1000) as u64;
        total_ticks = total_ticks.saturating_add(sample_durations[i] as u64);
        samples.push(HapSampleEntry {
            offset: sample_offsets[i],
            size: sample_sizes[i],
            pts_us,
            duration_us: dur_us,
        });
    }

    let total_us = ((total_ticks as u128) * 1_000_000u128 / (ts as u128)) as u64;
    let duration_ms = (total_us / 1000).max(
        samples
            .last()
            .map(|s| (s.pts_us + s.duration_us) / 1000)
            .unwrap_or(0),
    );
    let fps = if total_us > 0 {
        ((sample_count as f64) * 1_000_000.0 / (total_us as f64)).clamp(1.0, 240.0)
    } else {
        30.0
    };

    Ok(Some(HapStreamIndex {
        container: HapContainerFormat::Mov,
        variant,
        width,
        height,
        fps,
        duration_ms,
        samples,
    }))
}

fn parse_mov_stsd_hap(stsd: &[u8]) -> Option<(HapVariant, u32, u32)> {
    let entry_count = read_be_u32(stsd, 4)?;
    if entry_count == 0 {
        return None;
    }
    let mut off = 8usize;
    for _ in 0..entry_count {
        let entry_size = read_be_u32(stsd, off)? as usize;
        if entry_size < 36 || off.checked_add(entry_size)? > stsd.len() {
            return None;
        }
        let fourcc = [stsd[off + 4], stsd[off + 5], stsd[off + 6], stsd[off + 7]];
        if let Some(variant) = HapVariant::from_fourcc(fourcc) {
            let width = read_be_u16(stsd, off + 32)? as u32;
            let height = read_be_u16(stsd, off + 34)? as u32;
            return Some((variant, width, height));
        }
        off += entry_size;
    }
    None
}

fn index_avi_hap_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
) -> Result<HapStreamIndex, HapError> {
    if file_len < 12 {
        return Err(HapError::UnsupportedContainer);
    }
    let mut hdr = [0u8; 12];
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| HapError::IoError(e.to_string()))?;
    reader
        .read_exact(&mut hdr)
        .map_err(|e| HapError::IoError(e.to_string()))?;
    if &hdr[0..4] != b"RIFF" || &hdr[8..12] != b"AVI " {
        return Err(HapError::UnsupportedContainer);
    }

    let mut variant: Option<HapVariant> = None;
    let mut video_stream_idx: Option<usize> = None;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut avih_us_per_frame = 0u32;
    let mut stream_rate = 0u32;
    let mut stream_scale = 0u32;
    let mut samples: Vec<HapSampleEntry> = Vec::new();
    let mut current_stream_idx = 0usize;

    let mut pos = 12u64;
    while pos + 8 <= file_len {
        reader
            .seek(SeekFrom::Start(pos))
            .map_err(|e| HapError::IoError(e.to_string()))?;
        let mut ch = [0u8; 8];
        if reader.read_exact(&mut ch).is_err() {
            break;
        }
        let id = [ch[0], ch[1], ch[2], ch[3]];
        let size = u32::from_le_bytes([ch[4], ch[5], ch[6], ch[7]]) as u64;
        let payload_start = pos + 8;
        let next_pos = payload_start.saturating_add(size + (size & 1));
        if payload_start.saturating_add(size) > file_len {
            break;
        }

        if &id == b"LIST" && size >= 4 {
            let mut list_type = [0u8; 4];
            reader
                .read_exact(&mut list_type)
                .map_err(|e| HapError::IoError(e.to_string()))?;
            let list_end = payload_start + size;
            if &list_type == b"hdrl" {
                let hdrl_len = (size - 4) as usize;
                if hdrl_len <= MAX_MOV_MOOV_BYTES {
                    let mut buf = vec![0u8; hdrl_len];
                    reader
                        .read_exact(&mut buf)
                        .map_err(|e| HapError::IoError(e.to_string()))?;
                    parse_avi_hdrl(
                        &buf,
                        &mut avih_us_per_frame,
                        &mut current_stream_idx,
                        &mut video_stream_idx,
                        &mut variant,
                        &mut width,
                        &mut height,
                        &mut stream_rate,
                        &mut stream_scale,
                    );
                }
            } else if &list_type == b"movi" {
                let Some(stream_num) = video_stream_idx else {
                    return Err(HapError::NoHapVideoTrack);
                };
                if variant.is_none() {
                    return Err(HapError::NoHapVideoTrack);
                }
                let frame_dur_us = if stream_scale > 0 && stream_rate > 0 {
                    (((stream_scale as u128) * 1_000_000u128) / (stream_rate as u128)).max(1000)
                        as u64
                } else if avih_us_per_frame > 0 {
                    (avih_us_per_frame as u64).max(1000)
                } else {
                    33_333
                };
                scan_avi_movi(
                    reader,
                    payload_start + 4,
                    list_end,
                    stream_num,
                    frame_dur_us,
                    &mut samples,
                    0,
                )?;
            }
        }
        pos = next_pos;
    }

    let hap_variant = variant.ok_or(HapError::NoHapVideoTrack)?;
    if width == 0 || height == 0 || samples.is_empty() {
        return Err(HapError::NoHapVideoTrack);
    }

    let frame_dur_us = samples[0].duration_us.max(1000);
    let fps = (1_000_000.0 / (frame_dur_us as f64)).clamp(1.0, 240.0);
    let duration_ms = samples
        .last()
        .map(|s| (s.pts_us + s.duration_us) / 1000)
        .unwrap_or(0);

    Ok(HapStreamIndex {
        container: HapContainerFormat::Avi,
        variant: hap_variant,
        width,
        height,
        fps,
        duration_ms,
        samples,
    })
}

#[allow(clippy::too_many_arguments)]
fn parse_avi_hdrl(
    mut data: &[u8],
    avih_us_per_frame: &mut u32,
    current_stream_idx: &mut usize,
    video_stream_idx: &mut Option<usize>,
    variant: &mut Option<HapVariant>,
    width: &mut u32,
    height: &mut u32,
    stream_rate: &mut u32,
    stream_scale: &mut u32,
) {
    while data.len() >= 8 {
        let id = [data[0], data[1], data[2], data[3]];
        let size = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
        let padded = size.saturating_add(size & 1);
        if 8usize.saturating_add(size) > data.len() {
            break;
        }
        let payload = &data[8..8 + size];
        if &id == b"avih" && payload.len() >= 40 {
            *avih_us_per_frame = read_le_u32(payload, 0).unwrap_or(0);
            if *width == 0 {
                *width = read_le_u32(payload, 32).unwrap_or(0);
            }
            if *height == 0 {
                *height = read_le_u32(payload, 36).unwrap_or(0);
            }
        } else if &id == b"LIST" && payload.len() >= 4 && &payload[0..4] == b"strl" {
            let idx = *current_stream_idx;
            *current_stream_idx += 1;
            let mut strl = &payload[4..];
            let mut is_video = false;
            let mut handler_variant: Option<HapVariant> = None;
            let mut format_variant: Option<HapVariant> = None;
            let mut s_rate = 0u32;
            let mut s_scale = 0u32;
            let mut s_w = 0u32;
            let mut s_h = 0u32;

            while strl.len() >= 8 {
                let sid = [strl[0], strl[1], strl[2], strl[3]];
                let ssz = u32::from_le_bytes([strl[4], strl[5], strl[6], strl[7]]) as usize;
                let spad = ssz.saturating_add(ssz & 1);
                if 8usize.saturating_add(ssz) > strl.len() {
                    break;
                }
                let spayload = &strl[8..8 + ssz];
                if &sid == b"strh" && spayload.len() >= 28 {
                    if &spayload[0..4] == b"vids" {
                        is_video = true;
                        let fcc = [spayload[4], spayload[5], spayload[6], spayload[7]];
                        handler_variant = HapVariant::from_fourcc(fcc);
                        s_scale = read_le_u32(spayload, 20).unwrap_or(0);
                        s_rate = read_le_u32(spayload, 24).unwrap_or(0);
                    }
                } else if &sid == b"strf" && is_video && spayload.len() >= 20 {
                    let w_raw = i32::from_le_bytes([
                        spayload[4],
                        spayload[5],
                        spayload[6],
                        spayload[7],
                    ]);
                    let h_raw = i32::from_le_bytes([
                        spayload[8],
                        spayload[9],
                        spayload[10],
                        spayload[11],
                    ]);
                    s_w = w_raw.unsigned_abs();
                    s_h = h_raw.unsigned_abs();
                    let comp = [spayload[16], spayload[17], spayload[18], spayload[19]];
                    format_variant = HapVariant::from_fourcc(comp);
                }
                if 8usize.saturating_add(spad) > strl.len() {
                    break;
                }
                strl = &strl[8 + spad..];
            }

            if is_video && video_stream_idx.is_none() {
                if let Some(v) = format_variant.or(handler_variant) {
                    *video_stream_idx = Some(idx);
                    *variant = Some(v);
                    if s_w > 0 {
                        *width = s_w;
                    }
                    if s_h > 0 {
                        *height = s_h;
                    }
                    *stream_rate = s_rate;
                    *stream_scale = s_scale;
                }
            }
        }
        if 8usize.saturating_add(padded) > data.len() {
            break;
        }
        data = &data[8 + padded..];
    }
}

const MAX_AVI_LIST_DEPTH: u32 = 16;

fn scan_avi_movi<R: Read + Seek>(
    reader: &mut R,
    start: u64,
    end: u64,
    stream_num: usize,
    frame_dur_us: u64,
    samples: &mut Vec<HapSampleEntry>,
    depth: u32,
) -> Result<(), HapError> {
    if depth > MAX_AVI_LIST_DEPTH {
        return Err(HapError::InvalidContainer(
            "AVI LIST nesting exceeds safety limit".into(),
        ));
    }
    let target_dc = format!("{:02}dc", stream_num);
    let target_db = format!("{:02}db", stream_num);
    let mut pos = start;

    while pos + 8 <= end {
        reader
            .seek(SeekFrom::Start(pos))
            .map_err(|e| HapError::IoError(e.to_string()))?;
        let mut ch = [0u8; 8];
        if reader.read_exact(&mut ch).is_err() {
            break;
        }
        let id = [ch[0], ch[1], ch[2], ch[3]];
        let size = u32::from_le_bytes([ch[4], ch[5], ch[6], ch[7]]) as u64;
        let payload_start = pos + 8;
        let next_pos = payload_start.saturating_add(size + (size & 1));
        if payload_start.saturating_add(size) > end {
            break;
        }
        if &id == b"LIST" && size >= 4 {
            let mut ltype = [0u8; 4];
            reader
                .read_exact(&mut ltype)
                .map_err(|e| HapError::IoError(e.to_string()))?;
            if &ltype == b"rec " {
                scan_avi_movi(
                    reader,
                    payload_start + 4,
                    payload_start + size,
                    stream_num,
                    frame_dur_us,
                    samples,
                    depth.saturating_add(1),
                )?;
            }
        } else if &id == target_dc.as_bytes() || &id == target_db.as_bytes() {
            if samples.len() >= MAX_HAP_INDEX_SAMPLES {
                return Err(HapError::OutputTooLarge);
            }
            let size_u32 = u32::try_from(size)
                .map_err(|_| HapError::InvalidContainer("AVI chunk exceeds u32".into()))?;
            let pts_us = (samples.len() as u64).saturating_mul(frame_dur_us);
            samples.push(HapSampleEntry {
                offset: payload_start,
                size: size_u32,
                pts_us,
                duration_us: frame_dur_us,
            });
        }
        pos = next_pos;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_snappy_literals(raw: &[u8]) -> Vec<u8> {
        // Minimal Snappy encoder emitting raw literal chunks for deterministic unit tests.
        let mut out = Vec::new();
        let mut n = raw.len();
        loop {
            let mut byte = (n & 0x7F) as u8;
            n >>= 7;
            if n != 0 {
                byte |= 0x80;
            }
            out.push(byte);
            if n == 0 {
                break;
            }
        }
        let mut i = 0usize;
        while i < raw.len() {
            let chunk = (raw.len() - i).min(60);
            out.push((((chunk - 1) as u8) << 2) | 0);
            out.extend_from_slice(&raw[i..i + chunk]);
            i += chunk;
        }
        out
    }

    fn make_section(raw_type: u8, payload: &[u8]) -> Vec<u8> {
        let len = payload.len();
        let mut out = Vec::with_capacity(len + 8);
        if len <= 0x00FF_FFFF && len > 0 {
            let b = (len as u32).to_le_bytes();
            out.extend_from_slice(&[b[0], b[1], b[2], raw_type]);
        } else {
            out.extend_from_slice(&[0, 0, 0, raw_type]);
            out.extend_from_slice(&(len as u32).to_le_bytes());
        }
        out.extend_from_slice(payload);
        out
    }

    fn build_mov_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let total = (payload.len() + 8) as u32;
        let mut out = Vec::with_capacity(total as usize);
        out.extend_from_slice(&total.to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn hap_variant_format_mapping_and_blend_contracts() {
        let (pitch1, total1) = hap_texture_layout(1920, 1080, HapVariant::HapRgb);
        assert_eq!(pitch1, 480 * 8);
        assert_eq!(total1, 480 * 270 * 8);
        assert_eq!(HapVariant::HapRgb.dxgi_format_name(), "DXGI_FORMAT_BC1_UNORM");
        assert_eq!(HapVariant::from_fourcc(*b"Hap1"), Some(HapVariant::HapRgb));

        let (pitch3, total3) = hap_texture_layout(1920, 1080, HapVariant::HapAlpha);
        assert_eq!(pitch3, 480 * 16);
        assert_eq!(total3, 480 * 270 * 16);
        assert_eq!(HapVariant::HapAlpha.dxgi_format_name(), "DXGI_FORMAT_BC3_UNORM");
        assert_eq!(HapVariant::from_fourcc(*b"Hap5"), Some(HapVariant::HapAlpha));

        assert_eq!(HapVariant::HapQ.dxgi_format_name(), "DXGI_FORMAT_BC3_UNORM");
        assert_eq!(HapVariant::from_fourcc(*b"HapY"), Some(HapVariant::HapQ));
        assert!(HapVariant::HapQ.is_ycocg());
        assert!(!HapVariant::HapQ.has_alpha());

        for mode in ["normal", "screen", "add", "multiply"] {
            assert!(
                premultiply_alpha_required_for_blend(mode, HapVariant::HapAlpha),
                "HapAlpha must use premultiplied alpha for {}",
                mode
            );
            assert!(!premultiply_alpha_required_for_blend(mode, HapVariant::HapRgb));
            assert!(!premultiply_alpha_required_for_blend(mode, HapVariant::HapQ));
        }
        assert_eq!(align_to_block_dim(1), 4);
        assert_eq!(align_to_block_dim(1080), 1080);
        assert_eq!(align_to_block_dim(1081), 1084);
        assert_eq!(hap_texture_block_layout(10, 6, HapVariant::HapRgb), (24, 2, 48));
    }

    #[test]
    fn parses_standard_extended_and_multi_section_hap_headers() {
        let payload = [1u8, 2, 3, 4, 5];
        let frame = make_section(HAP_SECTION_COMPRESSOR_SNAPPY | HAP_SECTION_RGBA_DXT5, &payload);
        let parsed = parse_hap_section(&frame).expect("standard HAP header should parse");
        assert_eq!(parsed.variant, Some(HapVariant::HapAlpha));
        assert_eq!(parsed.compressor, HapCompressor::Snappy);
        assert_eq!(parsed.payload, &payload);

        // Extended 8-byte header
        let mut ext = vec![0, 0, 0, HAP_SECTION_COMPRESSOR_NONE | HAP_SECTION_YCOCG_DXT5];
        ext.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        ext.extend_from_slice(&payload);
        let parsed_ext = parse_hap_section(&ext).expect("extended HAP header should parse");
        assert_eq!(parsed_ext.variant, Some(HapVariant::HapQ));
        assert_eq!(parsed_ext.compressor, HapCompressor::None);
        assert_eq!(parsed_ext.payload, &payload);

        // Multi-section stream (e.g. decode instructions sub-sections)
        let mut multi = make_section(HAP_SECTION_CHUNK_SECOND_STAGE_COMPRESSOR_TABLE, &[0xA0, 0xB0]);
        multi.extend_from_slice(&make_section(
            HAP_SECTION_CHUNK_SIZE_TABLE,
            &[8, 0, 0, 0, 12, 0, 0, 0],
        ));
        let sections = parse_hap_sections(&multi).expect("multi-section stream should parse");
        assert_eq!(sections.len(), 2);
        assert_eq!(sections[0].raw_type, HAP_SECTION_CHUNK_SECOND_STAGE_COMPRESSOR_TABLE);
        assert_eq!(sections[1].raw_type, HAP_SECTION_CHUNK_SIZE_TABLE);

        // Reject unsupported multiple-images top-level frame cleanly (triggers FFmpeg fallback)
        let multi_img = make_section(HAP_SECTION_MULTIPLE_IMAGES, &[0u8; 8]);
        assert_eq!(
            decode_hap_frame(&multi_img, 4, 4),
            Err(HapError::UnsupportedSectionType(HAP_SECTION_MULTIPLE_IMAGES))
        );
    }

    #[test]
    fn decodes_uncompressed_snappy_and_complex_chunked_hap_frames() {
        // 8x4 HapQ -> 2x1 BC3 blocks -> 32 bytes total
        let raw_blocks: Vec<u8> = (0u8..32).collect();

        // Uncompressed
        let raw_pkt = make_section(HAP_SECTION_COMPRESSOR_NONE | HAP_SECTION_YCOCG_DXT5, &raw_blocks);
        let dec_raw = decode_hap_frame(&raw_pkt, 8, 4).expect("raw HapQ frame should decode");
        assert_eq!(dec_raw.variant, HapVariant::HapQ);
        assert_eq!(dec_raw.row_pitch, 32);
        assert_eq!(dec_raw.block_rows, 1);
        assert_eq!(dec_raw.data, raw_blocks);

        // Single Snappy section
        let snappy_blocks = encode_snappy_literals(&raw_blocks);
        let snappy_pkt = make_section(
            HAP_SECTION_COMPRESSOR_SNAPPY | HAP_SECTION_RGBA_DXT5,
            &snappy_blocks,
        );
        let dec_snappy = decode_hap_frame(&snappy_pkt, 8, 4).expect("snappy HapAlpha should decode");
        assert_eq!(dec_snappy.variant, HapVariant::HapAlpha);
        assert_eq!(dec_snappy.data, raw_blocks);

        // Complex (0xC0) with mixed None + Snappy chunks + optional offset table
        let chunk0 = &raw_blocks[..16];
        let chunk1 = encode_snappy_literals(&raw_blocks[16..]);
        let mut instr_body = make_section(
            HAP_SECTION_CHUNK_SECOND_STAGE_COMPRESSOR_TABLE,
            &[HAP_SECTION_COMPRESSOR_NONE, HAP_SECTION_COMPRESSOR_SNAPPY],
        );
        let mut size_table = Vec::new();
        size_table.extend_from_slice(&(chunk0.len() as u32).to_le_bytes());
        size_table.extend_from_slice(&(chunk1.len() as u32).to_le_bytes());
        instr_body.extend_from_slice(&make_section(HAP_SECTION_CHUNK_SIZE_TABLE, &size_table));
        let mut off_table = Vec::new();
        off_table.extend_from_slice(&0u32.to_le_bytes());
        off_table.extend_from_slice(&(chunk0.len() as u32).to_le_bytes());
        instr_body.extend_from_slice(&make_section(HAP_SECTION_CHUNK_OFFSET_TABLE, &off_table));

        let mut complex_payload = make_section(HAP_SECTION_DECODE_INSTRUCTIONS_CONTAINER, &instr_body);
        complex_payload.extend_from_slice(chunk0);
        complex_payload.extend_from_slice(&chunk1);
        let complex_pkt = make_section(
            HAP_SECTION_COMPRESSOR_COMPLEX | HAP_SECTION_YCOCG_DXT5,
            &complex_payload,
        );
        let dec_complex = decode_hap_frame(&complex_pkt, 8, 4).expect("complex HapQ should decode");
        assert_eq!(dec_complex.variant, HapVariant::HapQ);
        assert_eq!(dec_complex.data, raw_blocks);

        // Corrupt complex header missing size table
        let bad_instr = make_section(
            HAP_SECTION_DECODE_INSTRUCTIONS_CONTAINER,
            &make_section(HAP_SECTION_CHUNK_SECOND_STAGE_COMPRESSOR_TABLE, &[0xA0]),
        );
        let bad_complex = make_section(
            HAP_SECTION_COMPRESSOR_COMPLEX | HAP_SECTION_RGB_DXT1,
            &bad_instr,
        );
        assert_eq!(
            decode_hap_frame(&bad_complex, 4, 4),
            Err(HapError::InvalidComplexInstructions)
        );
    }

    #[test]
    fn decompress_snappy_handles_valid_and_rejects_corrupt_streams() {
        let stream = [10u8, 12, b'A', b'B', b'C', b'D', 9, 4];
        let decoded = decompress_snappy(&stream, 64).expect("valid snappy stream should decode");
        assert_eq!(decoded, b"ABCDABCDAB");

        assert_eq!(decompress_snappy(&stream, 4), Err(HapError::OutputTooLarge));
        assert_eq!(
            decompress_snappy(&[4, 0, b'X', 1, 0], 16),
            Err(HapError::CorruptSnappyStream)
        );
        // Offset larger than already emitted output
        assert_eq!(
            decompress_snappy(&[8, 0, b'X', 1, 5], 16),
            Err(HapError::CorruptSnappyStream)
        );
        // Truncated varint
        assert_eq!(
            decompress_snappy(&[0x80, 0x80], 16),
            Err(HapError::CorruptSnappyStream)
        );
        // Truncated 2-byte offset copy
        assert_eq!(
            decompress_snappy(&[4, 0, b'A', 2, 0x01], 16),
            Err(HapError::CorruptSnappyStream)
        );
        // Declared length mismatch (stream ends early)
        assert_eq!(
            decompress_snappy(&[10, 4, b'A', b'B'], 16),
            Err(HapError::CorruptSnappyStream)
        );
        // Truncated literal payload
        assert_eq!(
            decompress_snappy(&[4, 12, b'A'], 16),
            Err(HapError::CorruptSnappyStream)
        );
    }

    #[test]
    fn demuxes_mov_and_avi_hap_streams_and_rejects_non_hap() {
        // Build minimal MOV containing 2 HapY frames (4x4 -> 16 bytes each)
        let mut ftyp = Vec::new();
        ftyp.extend_from_slice(b"qt  ");
        ftyp.extend_from_slice(&0u32.to_be_bytes());
        let ftyp_box = build_mov_box(b"ftyp", &ftyp);

        let pkt0 = make_section(HAP_SECTION_COMPRESSOR_NONE | HAP_SECTION_YCOCG_DXT5, &[0x11u8; 16]);
        let pkt1 = make_section(HAP_SECTION_COMPRESSOR_NONE | HAP_SECTION_YCOCG_DXT5, &[0x22u8; 16]);
        let mut mdat_payload = Vec::new();
        mdat_payload.extend_from_slice(&pkt0);
        mdat_payload.extend_from_slice(&pkt1);
        let mdat_box = build_mov_box(b"mdat", &mdat_payload);
        let mdat_data_start = (ftyp_box.len() + 8) as u32;

        // mdhd (v0, timescale = 600)
        let mut mdhd = vec![0u8; 20];
        mdhd[12..16].copy_from_slice(&600u32.to_be_bytes());
        mdhd[16..20].copy_from_slice(&40u32.to_be_bytes());

        // stsd with HapY sample entry (width=4, height=4)
        let mut sample_entry = vec![0u8; 36];
        sample_entry[0..4].copy_from_slice(&36u32.to_be_bytes());
        sample_entry[4..8].copy_from_slice(b"HapY");
        sample_entry[32..34].copy_from_slice(&4u16.to_be_bytes());
        sample_entry[34..36].copy_from_slice(&4u16.to_be_bytes());
        let mut stsd = vec![0u8; 8];
        stsd[4..8].copy_from_slice(&1u32.to_be_bytes());
        stsd.extend_from_slice(&sample_entry);

        // stsz (uniform pkt0.len())
        let mut stsz = vec![0u8; 12];
        stsz[4..8].copy_from_slice(&(pkt0.len() as u32).to_be_bytes());
        stsz[8..12].copy_from_slice(&2u32.to_be_bytes());

        // stts (2 samples * 20 ticks = 30fps at timescale 600)
        let mut stts = vec![0u8; 16];
        stts[4..8].copy_from_slice(&1u32.to_be_bytes());
        stts[8..12].copy_from_slice(&2u32.to_be_bytes());
        stts[12..16].copy_from_slice(&20u32.to_be_bytes());

        // stsc (chunk 1 has 2 samples)
        let mut stsc = vec![0u8; 20];
        stsc[4..8].copy_from_slice(&1u32.to_be_bytes());
        stsc[8..12].copy_from_slice(&1u32.to_be_bytes());
        stsc[12..16].copy_from_slice(&2u32.to_be_bytes());
        stsc[16..20].copy_from_slice(&1u32.to_be_bytes());

        // stco (1 chunk offset pointing at mdat payload)
        let mut stco = vec![0u8; 12];
        stco[4..8].copy_from_slice(&1u32.to_be_bytes());
        stco[8..12].copy_from_slice(&mdat_data_start.to_be_bytes());

        let mut stbl = Vec::new();
        stbl.extend_from_slice(&build_mov_box(b"stsd", &stsd));
        stbl.extend_from_slice(&build_mov_box(b"stsz", &stsz));
        stbl.extend_from_slice(&build_mov_box(b"stts", &stts));
        stbl.extend_from_slice(&build_mov_box(b"stsc", &stsc));
        stbl.extend_from_slice(&build_mov_box(b"stco", &stco));
        let minf = build_mov_box(b"minf", &build_mov_box(b"stbl", &stbl));
        let mut mdia_body = build_mov_box(b"mdhd", &mdhd);
        mdia_body.extend_from_slice(&minf);
        let moov = build_mov_box(b"moov", &build_mov_box(b"trak", &build_mov_box(b"mdia", &mdia_body)));

        let mut mov = Vec::new();
        mov.extend_from_slice(&ftyp_box);
        mov.extend_from_slice(&mdat_box);
        mov.extend_from_slice(&moov);

        let mov_idx = parse_mov_hap_index(&mov).expect("valid HapY MOV should index");
        assert_eq!(mov_idx.container, HapContainerFormat::Mov);
        assert_eq!(mov_idx.variant, HapVariant::HapQ);
        assert_eq!(mov_idx.width, 4);
        assert_eq!(mov_idx.height, 4);
        assert_eq!(mov_idx.samples.len(), 2);
        assert_eq!(mov_idx.samples[1].offset - mov_idx.samples[0].offset, pkt0.len() as u64);
        assert_eq!(mov_idx.sample_index_for_ms(34), 1);

        // Build minimal AVI containing 1 Hap5 frame
        let mut avih = vec![0u8; 40];
        avih[0..4].copy_from_slice(&33_333u32.to_le_bytes());
        avih[32..36].copy_from_slice(&4u32.to_le_bytes());
        avih[36..40].copy_from_slice(&4u32.to_le_bytes());

        let mut strh = vec![0u8; 32];
        strh[0..4].copy_from_slice(b"vids");
        strh[4..8].copy_from_slice(b"Hap5");
        strh[20..24].copy_from_slice(&1u32.to_le_bytes());
        strh[24..28].copy_from_slice(&30u32.to_le_bytes());

        let mut strf = vec![0u8; 24];
        strf[0..4].copy_from_slice(&40u32.to_le_bytes());
        strf[4..8].copy_from_slice(&4i32.to_le_bytes());
        strf[8..12].copy_from_slice(&4i32.to_le_bytes());
        strf[16..20].copy_from_slice(b"Hap5");

        let mut strl = b"strl".to_vec();
        strl.extend_from_slice(b"strh");
        strl.extend_from_slice(&(strh.len() as u32).to_le_bytes());
        strl.extend_from_slice(&strh);
        strl.extend_from_slice(b"strf");
        strl.extend_from_slice(&(strf.len() as u32).to_le_bytes());
        strl.extend_from_slice(&strf);

        let mut hdrl = b"hdrl".to_vec();
        hdrl.extend_from_slice(b"avih");
        hdrl.extend_from_slice(&(avih.len() as u32).to_le_bytes());
        hdrl.extend_from_slice(&avih);
        hdrl.extend_from_slice(b"LIST");
        hdrl.extend_from_slice(&(strl.len() as u32).to_le_bytes());
        hdrl.extend_from_slice(&strl);

        let mut movi = b"movi".to_vec();
        movi.extend_from_slice(b"00dc");
        movi.extend_from_slice(&(pkt0.len() as u32).to_le_bytes());
        movi.extend_from_slice(&pkt0);

        let mut avi_body = b"AVI ".to_vec();
        avi_body.extend_from_slice(b"LIST");
        avi_body.extend_from_slice(&(hdrl.len() as u32).to_le_bytes());
        avi_body.extend_from_slice(&hdrl);
        avi_body.extend_from_slice(b"LIST");
        avi_body.extend_from_slice(&(movi.len() as u32).to_le_bytes());
        avi_body.extend_from_slice(&movi);

        let mut avi = b"RIFF".to_vec();
        avi.extend_from_slice(&(avi_body.len() as u32).to_le_bytes());
        avi.extend_from_slice(&avi_body);

        let avi_idx = parse_avi_hap_index(&avi).expect("valid Hap5 AVI should index");
        assert_eq!(avi_idx.container, HapContainerFormat::Avi);
        assert_eq!(avi_idx.variant, HapVariant::HapAlpha);
        assert_eq!(avi_idx.samples.len(), 1);
        assert_eq!(avi_idx.samples[0].size as usize, pkt0.len());

        // Reject non-HAP container cleanly
        let non_hap = mov.iter().copied().collect::<Vec<u8>>();
        let mut h264_mov = non_hap;
        if let Some(pos) = h264_mov.windows(4).position(|w| w == b"HapY") {
            h264_mov[pos..pos + 4].copy_from_slice(b"avc1");
        }
        assert_eq!(parse_mov_hap_index(&h264_mov), Err(HapError::NoHapVideoTrack));
    }

    #[test]
    fn hap_ycocg_shader_contract_covers_scaling_effects_and_premul_output() {
        assert!(HAP_YCOCG_PS_HLSL.contains("decode_hap_ycocg"));
        assert!(HAP_YCOCG_PS_HLSL.contains("255.0 / 8.0"));
        assert!(HAP_YCOCG_PS_HLSL.contains("128.0 / 255.0"));
        assert!(HAP_YCOCG_PS_HLSL.contains("cbuffer LayerEffects"));
        assert!(HAP_YCOCG_PS_HLSL.contains("return float4(saturate(rgb) * a, a);"));
        assert!(is_hap_file_candidate("clip.MOV"));
        assert!(is_hap_file_candidate("clip.avi"));
        assert!(!is_hap_file_candidate("clip.mp4"));
    }

    #[test]
    fn mov_parser_rejects_oversized_or_truncated_stsc_without_panicking() {
        let mut crafted = Vec::new();
        let make_box = |kind: &[u8; 4], payload: &[u8]| {
            let mut b = Vec::with_capacity(8 + payload.len());
            b.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
            b.extend_from_slice(kind);
            b.extend_from_slice(payload);
            b
        };
        let mut stsd_payload = vec![0u8; 8];
        stsd_payload[4..8].copy_from_slice(&1u32.to_be_bytes());
        let mut hap_entry = vec![0u8; 78];
        hap_entry[0..4].copy_from_slice(&78u32.to_be_bytes());
        hap_entry[4..8].copy_from_slice(b"Hap1");
        hap_entry[32..34].copy_from_slice(&64u16.to_be_bytes());
        hap_entry[34..36].copy_from_slice(&64u16.to_be_bytes());
        stsd_payload.extend_from_slice(&hap_entry);

        let mut stsz_payload = vec![0u8; 12];
        stsz_payload[4..8].copy_from_slice(&16u32.to_be_bytes()); // constant sample size
        stsz_payload[8..12].copy_from_slice(&1u32.to_be_bytes()); // 1 sample

        let mut stco_payload = vec![0u8; 12];
        stco_payload[4..8].copy_from_slice(&1u32.to_be_bytes());
        stco_payload[8..12].copy_from_slice(&100u32.to_be_bytes());

        // Claim 0xFFFF_FFFF stsc entries with only 8 bytes of payload.
        let mut stsc_payload = vec![0u8; 8];
        stsc_payload[4..8].copy_from_slice(&u32::MAX.to_be_bytes());

        let mut stbl_payload = Vec::new();
        stbl_payload.extend_from_slice(&make_box(b"stsd", &stsd_payload));
        stbl_payload.extend_from_slice(&make_box(b"stsz", &stsz_payload));
        stbl_payload.extend_from_slice(&make_box(b"stco", &stco_payload));
        stbl_payload.extend_from_slice(&make_box(b"stsc", &stsc_payload));

        let minf = make_box(b"minf", &make_box(b"stbl", &stbl_payload));
        let mut mdhd_payload = vec![0u8; 20];
        mdhd_payload[12..16].copy_from_slice(&30u32.to_be_bytes());
        let mut mdia_payload = make_box(b"mdhd", &mdhd_payload);
        mdia_payload.extend_from_slice(&minf);
        let trak = make_box(b"trak", &make_box(b"mdia", &mdia_payload));
        crafted.extend_from_slice(&make_box(b"moov", &trak));

        match parse_mov_hap_index(&crafted) {
            Err(HapError::InvalidContainer(msg)) => assert!(msg.contains("stsc"), "unexpected error: {}", msg),
            other => panic!("expected stsc InvalidContainer error, got {:?}", other),
        }
    }
}
