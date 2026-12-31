use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::io::Cursor;

// Only accept SpaceSift's 8-bit grayscale depth preview, never its RGB overlay.
pub(super) fn describe(encoded: &str, source_w: u64, source_h: u64) -> Option<Value> {
    if source_w.min(source_h) < 32 || source_w.max(source_h) > u32::MAX as u64 {
        return None;
    }
    let bytes = STANDARD.decode(encoded).ok()?;
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().ok()?;
    let info = reader.info();
    // SpaceSift scales the preview to fit 384x384, rounding the short side.
    let (width, height) = (info.width as u64, info.height as u64);
    if width.min(height) < 32
        || width.max(height) > 384
        || (width * source_h).abs_diff(height * source_w) > source_w.max(source_h)
        || info.color_type != png::ColorType::Grayscale
        || info.bit_depth != png::BitDepth::Eight
        || info.animation_control.is_some()
    {
        return None;
    }
    let mut pixels = vec![0; (width * height) as usize];
    reader.next_frame(&mut pixels).ok()?;
    Some(summarize(&pixels, width as usize, height as usize))
}

// Verify each resolution against the original pixels. Mixed-depth cells stay unknown.
fn grid(p: &[u8], w: usize, h: usize, n: usize) -> Vec<Vec<Option<u8>>> {
    let mut rows = vec![vec![None; n]; n];
    for (y, row) in rows.iter_mut().enumerate() {
        for (x, cell) in row.iter_mut().enumerate() {
            let mut hist = [0usize; 256];
            let (left, right, top, bottom) =
                (x * w / n, (x + 1) * w / n, y * h / n, (y + 1) * h / n);
            for line in top..bottom {
                for &v in &p[line * w + left..line * w + right] {
                    hist[v as usize] += 1;
                }
            }
            let count = (right - left) * (bottom - top);
            let quantile = |q| {
                let mut seen = 0;
                hist.iter()
                    .position(|&v| {
                        seen += v;
                        seen > q * count / 4
                    })
                    .unwrap()
            };
            if quantile(3) - quantile(1) <= 30 {
                *cell = Some(((quantile(2) * 100 + 127) / 255) as u8);
            }
        }
    }
    rows
}

fn summarize(p: &[u8], w: usize, h: usize) -> Value {
    let coarse = grid(p, w, h, 8);
    let fine = grid(p, w, h, 16);
    // Send only the three most varied reliable tiles to keep context bounded.
    let mut regions = Vec::new();
    for y in (0..16).step_by(4) {
        for x in (0..16).step_by(4) {
            let tile: Vec<_> = fine[y..y + 4].iter().map(|r| &r[x..x + 4]).collect();
            let values: Vec<_> = tile
                .iter()
                .flat_map(|r| r.iter().flatten().copied())
                .collect();
            if values.len() < 8 {
                continue;
            }
            let range = values.iter().max().unwrap() - values.iter().min().unwrap();
            if range >= 12 {
                regions.push((range, json!({"xy":[x,y],"near":tile})));
            }
        }
    }
    regions.sort_by_key(|r| std::cmp::Reverse(r.0));
    let tiles: Vec<_> = regions.into_iter().take(3).map(|r| r.1).collect();
    json!({"near":coarse,"regions16":tiles,"known16":fine.iter().flatten().flatten().count()})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scaled_depth_preview() {
        let mut bytes = Vec::new();
        let encoder = png::Encoder::new(&mut bytes, 384, 256);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&vec![128; 384 * 256])
            .unwrap();
        let encoded = STANDARD.encode(bytes);
        assert_eq!(describe(&encoded, 1200, 800).unwrap()["known16"], 256);
        assert!(describe(&encoded, 800, 1200).is_none());
    }
    #[test]
    fn multiscale_preserves_unknown_and_cell_order() {
        let p: Vec<u8> = (0..64 * 64)
            .map(|i| if i % 64 < 32 { 0 } else { 255 })
            .collect();
        let a = summarize(&p, 64, 64);
        assert_eq!(a["near"][0], json!([0, 0, 0, 0, 100, 100, 100, 100]));
        assert_eq!(a["known16"], 256);
        assert_eq!(a["regions16"], json!([]));
        let p: Vec<u8> = (0..64 * 64)
            .map(|i| if i % 8 < 4 { 0 } else { 255 })
            .collect();
        let b = summarize(&p, 64, 64);
        assert!(b["near"][0][0].is_null());
        assert_eq!(b["regions16"].as_array().unwrap().len(), 3);
        assert_eq!(b["regions16"][0]["near"][0], json!([0, 100, 0, 100]));
        assert!(describe("bad", 64, 64).is_none());
        assert!(describe("", u64::MAX, 64).is_none());
    }
}
