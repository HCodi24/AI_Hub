use axum::{body::Bytes, extract::Query, http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fmt::Write};
const BAD: StatusCode = StatusCode::UNPROCESSABLE_ENTITY;
type P = [f64; 3];
type Line = [f64; 4];
const AXES: [(usize, usize); 3] = [(0, 2), (0, 1), (1, 2)];
#[derive(Serialize)]
pub(crate) struct Drawing {
    min: P,
    max: P,
    views: [Vec<Line>; 4],
}
#[derive(Deserialize)]
pub(crate) struct Section {
    cut: f64,
}
struct Packet<'a>(&'a [u8]);
impl<'a> Packet<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (v, rest) = self.0.split_at_checked(n)?;
        self.0 = rest;
        Some(v)
    }
    fn word(&mut self) -> Option<usize> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?) as usize)
    }
    fn string(&mut self) -> Option<()> {
        let len = self.word()?;
        self.take(len.div_ceil(4) * 4)?;
        Some(())
    }
    fn color(&mut self) -> Option<()> {
        if self.word()? != 0 {
            self.take(24)?;
        }
        Some(())
    }
}
fn projections(data: &[u8], cut: f64) -> Option<Drawing> {
    if !cut.is_finite() || cut.abs() > 1e7 {
        return None;
    }
    let mut input = Packet(data);
    let mut out = Drawing {
        min: [f64::INFINITY; 3],
        max: [f64::NEG_INFINITY; 3],
        views: Default::default(),
    };
    let mut remaining = 1_000_000usize;
    let mut lines = 1_000_000usize;
    while !input.0.is_empty() {
        let len = input.word()?;
        let mut p = Packet(input.take(len)?);
        if p.word()? != 1 {
            return None;
        }
        p.string()?;
        p.word()?;
        p.string()?;
        p.color()?;
        while p.word()? != 0 {
            p.color()?;
            let (size, normals, indices) = (p.word()?, p.word()?, p.word()?);
            if size % 12 != 0 || indices % 12 != 0 || normals % 4 != 0 {
                return None;
            }
            remaining = remaining.checked_sub(indices / 12)?;
            let pos = p.take(size)?;
            p.take(normals)?;
            let vertex = |id: usize| -> Option<P> {
                let start = id.checked_mul(12)?;
                let mut point = [0.; 3];
                for (k, v) in point.iter_mut().enumerate() {
                    let at = start + k * 4;
                    *v = f32::from_le_bytes(pos.get(at..at + 4)?.try_into().ok()?) as f64;
                    if !v.is_finite() {
                        return None;
                    }
                }
                Some(point)
            };
            let mut edges: BTreeMap<(usize, usize), (usize, usize, [i32; 3])> = BTreeMap::new();
            let mut line = |a: P, b: P, i: usize| -> Option<()> {
                let (x, y) = if i == 3 { (0, 1) } else { AXES[i] };
                if a[x] != b[x] || a[y] != b[y] {
                    lines = lines.checked_sub(1)?;
                    out.views[i].push([a[x], a[y], b[x], b[y]]);
                }
                Some(())
            };
            for _ in 0..indices / 12 {
                let ids = [p.word()?, p.word()?, p.word()?];
                let pts = [vertex(ids[0])?, vertex(ids[1])?, vertex(ids[2])?];
                let [u, v, w] = pts;
                let signs = AXES.map(|(x, y)| {
                    let d = (v[x] - u[x]) * (w[y] - u[y]) - (v[y] - u[y]) * (w[x] - u[x]);
                    if d == 0. {
                        0
                    } else if d > 0. {
                        1
                    } else {
                        -1
                    }
                });
                let mut first = None;
                for j in 0..3 {
                    let k = (j + 1) % 3;
                    let (a, b) = (pts[j], pts[k]);
                    for d in 0..3 {
                        out.min[d] = out.min[d].min(a[d]);
                        out.max[d] = out.max[d].max(a[d]);
                    }
                    let key = (ids[j].min(ids[k]), ids[j].max(ids[k]));
                    if let Some((_, _, prev)) = edges.remove(&key) {
                        for i in 0..3 {
                            if signs[i] != prev[i] {
                                line(a, b, i)?;
                            }
                        }
                    } else {
                        edges.insert(key, (ids[j], ids[k], signs));
                    }
                    if (a[2] < cut) != (b[2] < cut) {
                        let t = (cut - a[2]) / (b[2] - a[2]);
                        let pt = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), cut];
                        if let Some(start) = first {
                            line(start, pt, 3)?;
                        } else {
                            first = Some(pt)
                        }
                    }
                }
            }
            for (_, (a, b, _)) in edges {
                let (a, b) = (vertex(a)?, vertex(b)?);
                for i in 0..3 {
                    line(a, b, i)?;
                }
            }
        }
    }
    out.min[0].is_finite().then_some(out)
}
pub(crate) async fn draw(
    Query(q): Query<Section>,
    body: Bytes,
) -> Result<Json<Drawing>, StatusCode> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let ticket = SLOTS
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _ticket = ticket;
        projections(&body, q.cut).map(Json).ok_or(BAD)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

#[derive(Deserialize)]
pub(crate) struct Page {
    lines: Vec<Line>,
    texts: Vec<(f64, f64, String)>,
}
pub(crate) async fn dxf(Json(page): Json<Page>) -> Result<String, StatusCode> {
    if page.lines.len() > 1_000_000 || page.texts.len() > 100 {
        return Err(BAD);
    }
    let mut s=String::from("0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n");
    for [x, y, u, v] in page.lines {
        let _ = writeln!(
            s,
            "0\nLINE\n8\n0\n10\n{x}\n20\n{}\n11\n{u}\n21\n{}",
            210. - y,
            210. - v
        );
    }
    for (x, y, label) in page.texts {
        if label.is_empty() {
            continue;
        }
        if label.len() > 1024 {
            return Err(BAD);
        }
        let mut value = String::new();
        for n in label.encode_utf16() {
            match n {
                10 | 13 => value.push(' '),
                32..=126 => value.push(n as u8 as char),
                _ => {
                    let _ = write!(value, "\\U+{n:04X}");
                }
            }
        }
        let y = 210. - y;
        let _ = writeln!(
            s,
            "0\nTEXT\n8\n0\n10\n{x}\n20\n{y}\n40\n3\n1\n{value}\n72\n1\n11\n{x}\n21\n{y}"
        );
    }
    s.push_str("0\nENDSEC\n0\nEOF\n");
    Ok(s.replace('\n', "\r\n"))
}

pub(crate) async fn pdf(image: Bytes) -> Result<Vec<u8>, StatusCode> {
    if !image.starts_with(&[255, 216]) || !image.ends_with(&[255, 217]) {
        return Err(BAD);
    }
    use std::io::Write;
    let draw = "q 841.89 0 0 595.28 0 0 cm /Picture Do Q\n";
    let mut data = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![];
    for object in [
    "<< /Type /Catalog /Pages 2 0 R >>".into(),
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 841.89 595.28] /Resources << /XObject << /Picture 5 0 R >> >> /Contents 4 0 R >>".into(),
    format!("<< /Length {} >>\nstream\n{draw}endstream",draw.len()),
    format!("<< /Type /XObject /Subtype /Image /Width 3564 /Height 2520 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream",image.len())]{
    offsets.push(data.len());
    let _=writeln!(data,"{} 0 obj\n{object}",offsets.len());
    if offsets.len()==5{data.extend_from_slice(&image);data.extend_from_slice(b"\nendstream\n");}
    data.extend_from_slice(b"endobj\n");
 }
    let start = data.len();
    data.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets {
        let _ = writeln!(data, "{offset:010} 00000 n ");
    }
    let _ = writeln!(
        data,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF"
    );
    Ok(data)
}
