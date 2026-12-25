//! Pure-Rust HAP / HAP Alpha / HAP Q container section parser and Snappy
//! decompressor for direct GPU BC1/BC3 texture uploads on D3D11.
//!
//! Zero `unsafe` code and zero C/FFI dependencies. Bypasses full CPU RGBA
//! expansion by validating and decompressing straight into tightly packed
//! DXT1 (`BC1_UNORM`) / DXT5 (`BC3_UNORM`) block buffers.

use serde::{Deserialize, Serialize};

/// Hard safety cap for a single decoded HAP texture plane (128 MiB).
pub const MAX_HAP_TEXTURE_BYTES: usize = 128 * 1024 * 1024;

/// HAP top-level texture compression format flags (per official HAP spec).
pub const HAP_SECTION_RGB_DXT1: u8 = 0x0B;
pub const HAP_SECTION_RGBA_DXT5: u8 = 0x0E;
pub const HAP_SECTION_YCOCG_DXT5: u8 = 0x0F;
pub const HAP_SECTION_A_RGTC1: u8 = 0x01;
pub const HAP_SECTION_COMPRESSOR_NONE: u8 = 0xA0;
pub const HAP_SECTION_COMPRESSOR_SNAPPY: u8 = 0xB0;
pub const HAP_SECTION_COMPRESSOR_COMPLEX: u8 = 0xC0;
pub const HAP_SECTION_MULTIPLE_IMAGES: u8 = 0x0D;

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
    pub payload: &'a [u8],
}

/// Errors produced by the HAP parser or Snappy decompressor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HapError {
    TruncatedHeader,
    InvalidSectionSize,
    UnsupportedSectionType(u8),
    OutputTooLarge,
    CorruptSnappyStream,
}

/// Computes the tightly packed byte size and row pitch for a BC1/BC3 texture.
pub fn hap_texture_layout(width: u32, height: u32, variant: HapVariant) -> (usize, usize) {
    let blocks_x = ((width as usize).saturating_add(3)) / 4;
    let blocks_y = ((height as usize).saturating_add(3)) / 4;
    let row_pitch = blocks_x.saturating_mul(variant.bytes_per_block());
    let total_bytes = row_pitch.saturating_mul(blocks_y);
    (row_pitch, total_bytes)
}

/// Classifies the lower nibble / full section byte into a `HapVariant`.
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
        payload: &data[header_len..end],
    })
}

/// Premultiplied-alpha contract matching VJexa's D3D11 blend states.
pub fn premultiply_alpha_required_for_blend(blend_mode: &str, variant: HapVariant) -> bool {
    if !variant.has_alpha() {
        return false;
    }
    matches!(
        blend_mode.trim().to_ascii_lowercase().as_str(),
        "normal" | "screen" | "add" | "multiply"
    )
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
                    len += 1;
                    pos += extra_bytes;
                }
                if pos + len > src.len() || out.len() + len > expected_len {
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
    if offset == 0 || offset > out.len() || out.len() + len > expected_len {
        return Err(HapError::CorruptSnappyStream);
    }
    for _ in 0..len {
        let b = out[out.len() - offset];
        out.push(b);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hap_texture_layout_computes_bc1_and_bc3_sizes() {
        let (pitch1, total1) = hap_texture_layout(1920, 1080, HapVariant::HapRgb);
        assert_eq!(pitch1, 480 * 8);
        assert_eq!(total1, 480 * 270 * 8);
        assert_eq!(HapVariant::HapRgb.dxgi_format_name(), "DXGI_FORMAT_BC1_UNORM");

        let (pitch3, total3) = hap_texture_layout(1920, 1080, HapVariant::HapAlpha);
        assert_eq!(pitch3, 480 * 16);
        assert_eq!(total3, 480 * 270 * 16);
        assert_eq!(HapVariant::HapAlpha.dxgi_format_name(), "DXGI_FORMAT_BC3_UNORM");
        assert!(HapVariant::HapQ.is_ycocg());
        assert!(premultiply_alpha_required_for_blend("screen", HapVariant::HapAlpha));
        assert!(!premultiply_alpha_required_for_blend("normal", HapVariant::HapRgb));
    }

    #[test]
    fn parses_standard_and_extended_hap_section_headers() {
        let payload = [1u8, 2, 3, 4, 5];
        let mut frame = vec![payload.len() as u8, 0, 0, HAP_SECTION_COMPRESSOR_SNAPPY | HAP_SECTION_RGBA_DXT5];
        frame.extend_from_slice(&payload);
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
    }

    #[test]
    fn decompress_snappy_handles_literals_and_overlapping_copy() {
        // Expected output: "ABCDABCDAB" (10 bytes)
        // varint len = 10, literal "ABCD" (tag = ((4-1)<<2)|0 = 12), copy-1 len=6 offset=4 (tag = ((6-4)<<2)|1 = 9, off=4)
        let stream = [10u8, 12, b'A', b'B', b'C', b'D', 9, 4];
        let decoded = decompress_snappy(&stream, 64).expect("valid snappy stream should decode");
        assert_eq!(decoded, b"ABCDABCDAB");

        // Rejects oversized declared length
        assert_eq!(
            decompress_snappy(&stream, 4),
            Err(HapError::OutputTooLarge)
        );
        // Rejects invalid zero backreference offset
        assert_eq!(
            decompress_snappy(&[4, 0, b'X', 1, 0], 16),
            Err(HapError::CorruptSnappyStream)
        );
    }
}
