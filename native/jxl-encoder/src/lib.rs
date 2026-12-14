use jxl_encoder::bit_writer::BitWriter;
use jxl_encoder::container::{
    is_container, wrap_in_container, wrap_in_container_jxlp,
};
use jxl_encoder::headers::color_encoding::{ColorEncoding, RenderingIntent};
use jxl_encoder::headers::file_header::{BitDepth, FileHeader, ImageMetadata, Orientation};
use jxl_encoder::jpeg::{encode_jpeg_to_jxl_container, read_jpeg};
use jxl_encoder::{LosslessConfig, PixelLayout};

const JXL_CONTAINER_SIG: [u8; 12] = [
    0x00, 0x00, 0x00, 0x0C, b'J', b'X', b'L', b' ', 0x0D, 0x0A, 0x87, 0x0A,
];

fn map_exif_orientation(val: u8) -> Option<Orientation> {
    match val {
        1 => Some(Orientation::Identity),
        2 => Some(Orientation::FlipHorizontal),
        3 => Some(Orientation::Rotate180),
        4 => Some(Orientation::FlipVertical),
        5 => Some(Orientation::Transpose),
        6 => Some(Orientation::Rotate90CW),
        7 => Some(Orientation::AntiTranspose),
        8 => Some(Orientation::Rotate90CCW),
        _ => None,
    }
}

/// Extract EXIF IFD0 Orientation (tag 0x0112) from TIFF or `Exif\0\0` payload.
fn extract_exif_orientation(raw: &[u8]) -> Option<u8> {
    let tiff = if raw.starts_with(b"Exif\0\0") {
        &raw[6..]
    } else {
        raw
    };
    if tiff.len() < 8 {
        return None;
    }

    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };

    let read_u16 = |off: usize| -> Option<u16> {
        let bytes: [u8; 2] = tiff.get(off..off + 2)?.try_into().ok()?;
        Some(if little_endian {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    };
    let read_u32 = |off: usize| -> Option<u32> {
        let bytes: [u8; 4] = tiff.get(off..off + 4)?.try_into().ok()?;
        Some(if little_endian {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    };

    if read_u16(2)? != 42 {
        return None;
    }

    let ifd0_offset = read_u32(4)? as usize;
    let entry_count = read_u16(ifd0_offset)? as usize;
    let entries_start = ifd0_offset.checked_add(2)?;

    for i in 0..entry_count {
        let entry_off = entries_start.checked_add(i * 12)?;
        if entry_off + 12 > tiff.len() {
            break;
        }
        let tag = read_u16(entry_off)?;
        let field_type = read_u16(entry_off + 2)?;
        let count = read_u32(entry_off + 4)?;
        if tag == 0x0112 && field_type == 3 && count == 1 {
            let value = read_u16(entry_off + 8)?;
            if (1..=8).contains(&value) {
                return Some(value as u8);
            }
        }
    }

    None
}

struct ParsedJxlpContainer<'a> {
    cs_part1: &'a [u8],
    cs_part2: &'a [u8],
    jbrd: &'a [u8],
    exif: Option<&'a [u8]>,
    xmp: Option<&'a [u8]>,
}

fn parse_jxlp_container(data: &[u8]) -> Option<ParsedJxlpContainer<'_>> {
    if !data.starts_with(&JXL_CONTAINER_SIG) {
        return None;
    }

    let mut pos = JXL_CONTAINER_SIG.len();
    let mut cs_part1: Option<&[u8]> = None;
    let mut cs_part2: Option<&[u8]> = None;
    let mut jbrd: Option<&[u8]> = None;
    let mut exif: Option<&[u8]> = None;
    let mut xmp: Option<&[u8]> = None;

    while pos + 8 <= data.len() {
        let size32 = u32::from_be_bytes(data[pos..pos + 4].try_into().ok()?);
        let box_type: [u8; 4] = data[pos + 4..pos + 8].try_into().ok()?;
        let (box_len, header_len) = match size32 {
            0 => (data.len() - pos, 8usize),
            1 => {
                if pos + 16 > data.len() {
                    return None;
                }
                let size64 = u64::from_be_bytes(data[pos + 8..pos + 16].try_into().ok()?);
                (usize::try_from(size64).ok()?, 16usize)
            }
            n => (n as usize, 8usize),
        };
        if box_len < header_len || pos + box_len > data.len() {
            return None;
        }
        let payload = &data[pos + header_len..pos + box_len];

        match &box_type {
            b"jxlp" => {
                if payload.len() < 4 {
                    return None;
                }
                let counter = u32::from_be_bytes(payload[0..4].try_into().ok()?);
                let seq = counter & 0x7FFF_FFFF;
                let cs_bytes = &payload[4..];
                if seq == 0 {
                    cs_part1 = Some(cs_bytes);
                } else if seq == 1 {
                    cs_part2 = Some(cs_bytes);
                } else {
                    return None;
                }
            }
            b"jbrd" => {
                jbrd = Some(payload);
            }
            b"Exif" => {
                if payload.len() >= 4 {
                    let tiff_offset = u32::from_be_bytes(payload[0..4].try_into().ok()?) as usize;
                    let start = 4usize.checked_add(tiff_offset)?;
                    if start <= payload.len() {
                        exif = Some(&payload[start..]);
                    }
                }
            }
            b"xml " => {
                xmp = Some(payload);
            }
            _ => {}
        }

        pos += box_len;
    }

    Some(ParsedJxlpContainer {
        cs_part1: cs_part1?,
        cs_part2: cs_part2?,
        jbrd: jbrd?,
        exif,
        xmp,
    })
}

fn build_jpeg_file_header(width: u32, height: u32, is_gray: bool, orientation: Orientation) -> FileHeader {
    let color_encoding = if is_gray {
        ColorEncoding {
            rendering_intent: RenderingIntent::Relative,
            ..ColorEncoding::gray()
        }
    } else {
        ColorEncoding::srgb()
    };

    FileHeader {
        width,
        height,
        metadata: ImageMetadata {
            bit_depth: BitDepth::uint8(),
            color_encoding,
            extra_channels: Vec::new(),
            orientation,
            xyb_encoded: false,
            ..ImageMetadata::default()
        },
    }
}

/// Apply EXIF orientation to the JXL codestream `FileHeader` so browsers and
/// pure-Rust decoders honor EXIF rotation automatically.
fn maybe_patch_jpeg_orientation(
    container: Vec<u8>,
    width: u32,
    height: u32,
    is_gray: bool,
) -> core::result::Result<Vec<u8>, String> {
    let parsed = match parse_jxlp_container(&container) {
        Some(p) => p,
        None => return Ok(container),
    };

    let orientation_val = parsed.exif.and_then(extract_exif_orientation).unwrap_or(1);
    if orientation_val == 1 {
        return Ok(container);
    }
    let orientation = match map_exif_orientation(orientation_val) {
        Some(o) => o,
        None => return Ok(container),
    };

    let mut orig_writer = BitWriter::new();
    build_jpeg_file_header(width, height, is_gray, Orientation::Identity)
        .write(&mut orig_writer)
        .map_err(|e| format!("jxl file header write error: {e}"))?;
    let orig_cs_part1 = orig_writer.finish_with_padding();

    if orig_cs_part1.as_slice() != parsed.cs_part1 {
        // JPEG carries both non-identity EXIF orientation and an ICC profile; rewriting
        // bit-packed ICC bytes without re-encoding could shift trailing bit alignment.
        return Err("oriented_jpeg_with_icc".to_owned());
    }

    let mut new_writer = BitWriter::new();
    build_jpeg_file_header(width, height, is_gray, orientation)
        .write(&mut new_writer)
        .map_err(|e| format!("jxl oriented header write error: {e}"))?;
    let new_cs_part1 = new_writer.finish_with_padding();

    Ok(wrap_in_container_jxlp(
        &new_cs_part1,
        parsed.cs_part2,
        parsed.jbrd,
        parsed.exif,
        parsed.xmp,
    ))
}

fn encode_jpeg_bytes(bytes: &[u8]) -> core::result::Result<Vec<u8>, String> {
    let jpeg = read_jpeg(bytes).map_err(|e| format!("jpeg parse failed: {e}"))?;
    let is_gray = jpeg.components.len() == 1;
    let container = encode_jpeg_to_jxl_container(&jpeg)
        .map_err(|e| format!("jpeg lossless jxl encode failed: {e}"))?;
    maybe_patch_jpeg_orientation(container, jpeg.width, jpeg.height, is_gray)
}

fn encode_pixels_bytes(
    pixels: &[u8],
    width: u32,
    height: u32,
    channels: u32,
    effort: u8,
    progressive: bool,
) -> core::result::Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("Image dimensions must be non-zero".to_owned());
    }
    if channels != 3 && channels != 4 {
        return Err("Pixel channels must be 3 (RGB) or 4 (RGBA)".to_owned());
    }

    let expected_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(channels as usize))
        .ok_or_else(|| "Image dimensions overflow".to_owned())?;

    if pixels.len() != expected_len {
        return Err(format!(
            "Expected {expected_len} pixel bytes, got {}",
            pixels.len()
        ));
    }

    let config = LosslessConfig::new()
        .with_effort(effort.clamp(1, 9))
        .with_squeeze(progressive)
        .with_threads(2);

    // Strip opaque alpha channel so Modular encodes RGB8 instead of paying extra-channel overhead.
    let mut rgb_storage: Vec<u8>;
    let (encode_slice, layout): (&[u8], PixelLayout) = if channels == 4
        && pixels.chunks_exact(4).all(|px| px[3] == 255)
    {
        rgb_storage = Vec::with_capacity((width as usize) * (height as usize) * 3);
        for px in pixels.chunks_exact(4) {
            rgb_storage.extend_from_slice(&px[0..3]);
        }
        (&rgb_storage, PixelLayout::Rgb8)
    } else if channels == 4 {
        (pixels, PixelLayout::Rgba8)
    } else {
        (pixels, PixelLayout::Rgb8)
    };

    let encoded = config
        .encode(encode_slice, width, height, layout)
        .map_err(|e| format!("pixel lossless jxl encode failed: {e}"))?;

    if is_container(&encoded) {
        Ok(encoded)
    } else {
        Ok(wrap_in_container(&encoded, None, None))
    }
}

#[cfg(not(test))]
mod napi_bindings {
    use super::{encode_jpeg_bytes, encode_pixels_bytes};
    use napi::bindgen_prelude::*;
    use napi_derive::napi;

    pub struct EncodeJpegTask {
        bytes: Vec<u8>,
    }

    #[napi]
    impl Task for EncodeJpegTask {
        type Output = Vec<u8>;
        type JsValue = Buffer;

        fn compute(&mut self) -> Result<Self::Output> {
            encode_jpeg_bytes(&self.bytes).map_err(Error::from_reason)
        }

        fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
            Ok(output.into())
        }
    }

    pub struct EncodePixelsTask {
        pixels: Vec<u8>,
        width: u32,
        height: u32,
        channels: u32,
        effort: u8,
        progressive: bool,
    }

    #[napi]
    impl Task for EncodePixelsTask {
        type Output = Vec<u8>;
        type JsValue = Buffer;

        fn compute(&mut self) -> Result<Self::Output> {
            encode_pixels_bytes(
                &self.pixels,
                self.width,
                self.height,
                self.channels,
                self.effort,
                self.progressive,
            )
            .map_err(Error::from_reason)
        }

        fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
            Ok(output.into())
        }
    }

    #[napi]
    pub fn encode_jpeg_lossless_jxl(jpeg: Buffer) -> AsyncTask<EncodeJpegTask> {
        AsyncTask::new(EncodeJpegTask {
            bytes: jpeg.to_vec(),
        })
    }

    #[napi]
    pub fn encode_pixels_lossless_jxl(
        pixels: Buffer,
        width: u32,
        height: u32,
        channels: u32,
        effort: Option<u32>,
        progressive: Option<bool>,
    ) -> AsyncTask<EncodePixelsTask> {
        let clamped_effort = effort.unwrap_or(7).clamp(1, 9) as u8;
        AsyncTask::new(EncodePixelsTask {
            pixels: pixels.to_vec(),
            width,
            height,
            channels,
            effort: clamped_effort,
            progressive: progressive.unwrap_or(true),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_minimal_tiff_exif(little_endian: bool, orientation: u16) -> Vec<u8> {
        let mut out = Vec::new();
        if little_endian {
            out.extend_from_slice(b"II");
            out.extend_from_slice(&42u16.to_le_bytes());
            out.extend_from_slice(&8u32.to_le_bytes());
            out.extend_from_slice(&1u16.to_le_bytes());
            out.extend_from_slice(&0x0112u16.to_le_bytes());
            out.extend_from_slice(&3u16.to_le_bytes());
            out.extend_from_slice(&1u32.to_le_bytes());
            out.extend_from_slice(&orientation.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
        } else {
            out.extend_from_slice(b"MM");
            out.extend_from_slice(&42u16.to_be_bytes());
            out.extend_from_slice(&8u32.to_be_bytes());
            out.extend_from_slice(&1u16.to_be_bytes());
            out.extend_from_slice(&0x0112u16.to_be_bytes());
            out.extend_from_slice(&3u16.to_be_bytes());
            out.extend_from_slice(&1u32.to_be_bytes());
            out.extend_from_slice(&orientation.to_be_bytes());
            out.extend_from_slice(&0u16.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
        }
        out
    }

    #[test]
    fn parses_exif_orientation_both_byte_orders() {
        let le = build_minimal_tiff_exif(true, 6);
        assert_eq!(extract_exif_orientation(&le), Some(6));

        let mut prefixed = b"Exif\0\0".to_vec();
        prefixed.extend_from_slice(&build_minimal_tiff_exif(false, 8));
        assert_eq!(extract_exif_orientation(&prefixed), Some(8));
    }

    #[test]
    fn encodes_pixels_lossless_progressive_container() {
        let mut rgba = Vec::with_capacity(16 * 12 * 4);
        for y in 0..12u8 {
            for x in 0..16u8 {
                rgba.extend_from_slice(&[x * 16, y * 20, 120, 255]);
            }
        }
        let encoded = encode_pixels_bytes(&rgba, 16, 12, 4, 3, true).expect("encode pixels");
        assert!(is_container(&encoded));
    }

    #[test]
    fn patches_oriented_jpeg_container_file_header() {
        let mut w = BitWriter::new();
        build_jpeg_file_header(64, 48, false, Orientation::Identity)
            .write(&mut w)
            .unwrap();
        let cs1 = w.finish_with_padding();
        let cs2 = vec![0xAA, 0xBB];
        let jbrd = vec![0x01, 0x02];
        let exif = build_minimal_tiff_exif(false, 6);
        let orig = wrap_in_container_jxlp(&cs1, &cs2, &jbrd, Some(&exif), None);

        let patched = maybe_patch_jpeg_orientation(orig, 64, 48, false).expect("patch orientation");
        let parsed = parse_jxlp_container(&patched).expect("parse patched");
        assert_ne!(parsed.cs_part1, cs1.as_slice());

        let mut expected_w = BitWriter::new();
        build_jpeg_file_header(64, 48, false, Orientation::Rotate90CW)
            .write(&mut expected_w)
            .unwrap();
        assert_eq!(parsed.cs_part1, expected_w.finish_with_padding().as_slice());
        assert_eq!(parsed.cs_part2, cs2.as_slice());
        assert_eq!(parsed.jbrd, jbrd.as_slice());
        assert_eq!(parsed.exif, Some(exif.as_slice()));
    }
}
