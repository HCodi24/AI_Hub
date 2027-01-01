//! Registered silhouette comparison. Scale is fitted uniformly, never per axis.
//! Staging still verifies the real dimensions, solids and locked contours.
use super::{json, native_step, Deserialize, Input, Json, Packet, StatusCode, Value};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};

const N: usize = 128;
const PIXELS: usize = N * N;
type Mask = Vec<bool>;
type Triangle = [[f64; 3]; 3];

#[derive(Deserialize)]
pub(crate) struct Request {
    doc: Input,
    photos: [Photo; 4],
    previous: Option<[View; 4]>,
}
#[derive(Deserialize)]
struct Photo {
    rgb: String,
    azimuth: Option<i32>,
}
#[derive(Deserialize, serde::Serialize, Clone, Copy)]
struct View {
    azimuth: i32,
    elevation: i32,
    iou: f64,
}

fn silhouette(photo: &Photo) -> Result<Mask> {
    let rgb = STANDARD.decode(&photo.rgb)?;
    ensure!(rgb.len() == 3 * PIXELS);
    let border = |i: usize| i % N == 0 || i % N == N - 1 || i < N || i >= PIXELS - N;
    let mut bg = [0u8; 3];
    for (k, c) in bg.iter_mut().enumerate() {
        let mut samples: Vec<_> = (0..PIXELS)
            .filter(|&i| border(i))
            .map(|i| rgb[3 * i + k])
            .collect();
        samples.sort_unstable();
        *c = samples[samples.len() / 2];
    }
    let mask: Mask = rgb
        .chunks_exact(3)
        .map(|p| p.iter().zip(bg).any(|(&a, b)| a.abs_diff(b) > 35))
        .collect();
    let ids: Vec<_> = (0..PIXELS).filter(|&i| mask[i]).collect();
    // Reject cropped subjects and cluttered borders instead of ranking unreliable masks.
    ensure!(
        (200..PIXELS * 9 / 10).contains(&ids.len())
            && ids.iter().filter(|&&i| border(i)).count() < 8
    );
    let bounds = ids.iter().map(|i| [(i % N) as f64, (i / N) as f64]);
    let (cx, cy, scale) = frame(bounds)?;
    Ok((0..PIXELS)
        .map(|i| {
            let x = (cx + (i % N) as f64 / scale - 63.5 / scale).round();
            let y = (cy + (i / N) as f64 / scale - 63.5 / scale).round();
            (0.0..N as f64).contains(&x)
                && (0.0..N as f64).contains(&y)
                && mask[y as usize * N + x as usize]
        })
        .collect())
}

fn frame(points: impl Iterator<Item = [f64; 2]>) -> Result<(f64, f64, f64)> {
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for p in points {
        for j in 0..2 {
            lo[j] = lo[j].min(p[j]);
            hi[j] = hi[j].max(p[j]);
        }
    }
    let span = (hi[0] - lo[0]).max(hi[1] - lo[1]);
    ensure!(span.is_finite() && span > 0.);
    Ok((
        (lo[0] + hi[0]) / 2.,
        (lo[1] + hi[1]) / 2.,
        (N - 8) as f64 / span,
    ))
}

fn render(mesh: &[Triangle], az: i32, el: i32, step: usize) -> Result<Mask> {
    let (sa, ca) = (az as f64).to_radians().sin_cos();
    let (se, ce) = (el as f64).to_radians().sin_cos();
    let project = |[x, y, z]: [f64; 3]| [ca * x + sa * y, se * (sa * x - ca * y) - ce * z];
    let triangles = mesh.iter().step_by(step);
    let (cx, cy, k) = frame(triangles.clone().flatten().copied().map(project))?;
    let mut mask = vec![false; PIXELS];
    for tri in triangles {
        let p = tri.map(|v| {
            let [x, y] = project(v);
            [(x - cx) * k + 64., (y - cy) * k + 64.]
        });
        let mut rows = p.map(|q| (q[1] - 0.5).ceil() as usize);
        rows.sort_unstable();
        for row in rows[0]..rows[2].min(N) {
            let y = row as f64 + 0.5;
            let (mut left, mut right) = (N, 0);
            for (a, b) in [(0, 1), (1, 2), (2, 0)] {
                let ([x0, y0], [x1, y1]) = (p[a], p[b]);
                if (y0 > y) != (y1 > y) {
                    let x = (x0 + (x1 - x0) * (y - y0) / (y1 - y0) - 0.5).ceil() as usize;
                    left = left.min(x);
                    right = right.max(x.min(N));
                }
            }
            if left < right {
                mask[row * N + left..row * N + right].fill(true);
            }
        }
    }
    Ok(mask)
}

fn iou(a: &Mask, b: &Mask) -> f64 {
    let (mut both, mut either) = (0, 0);
    for (&x, &y) in a.iter().zip(b) {
        both += (x && y) as usize;
        either += (x || y) as usize;
    }
    both as f64 / either.max(1) as f64
}

fn compare(mesh: &[Triangle], photos: [Photo; 4], previous: Option<[View; 4]>) -> Result<Value> {
    let mut views = Vec::new();
    let mut overlays = Vec::new();
    let targets = photos.iter().map(silhouette).collect::<Result<Vec<_>>>()?;
    // A labelled turntable sequence shares one elevation. Fit it jointly so a
    // missing accessory cannot flip a single camera to the underside.
    let elevations = [-30, 0, 15, 25, 35, 45, 65, 90];
    let labelled = photos.iter().all(|p| p.azimuth.is_some());
    let mut common = (-1., 0);
    if previous.is_none() && labelled {
        for el in elevations {
            let mut sum = 0.;
            for (p, target) in photos.iter().zip(&targets) {
                sum += iou(
                    target,
                    &render(mesh, p.azimuth.unwrap().rem_euclid(360), el, 1)?,
                );
            }
            if sum > common.0 {
                common = (sum, el);
            }
        }
    }
    for (i, photo) in photos.iter().enumerate() {
        let target = &targets[i];
        let (azimuth, elevation) = if let Some(old) = previous {
            let v = old[i];
            ensure!(
                (0..360).contains(&v.azimuth)
                    && (-90..=90).contains(&v.elevation)
                    && (0.0..=1.0).contains(&v.iou)
            );
            (v.azimuth, v.elevation)
        } else if labelled {
            (photo.azimuth.unwrap().rem_euclid(360), common.1)
        } else {
            // Use labelled azimuths when available. Coarse search uses a bounded mesh sample.
            let angles: Vec<_> = photo
                .azimuth
                .map(|a| vec![a.rem_euclid(360)])
                .unwrap_or_else(|| (0..360).step_by(15).collect());
            let mut candidates = Vec::new();
            for az in angles {
                for el in elevations {
                    let mask = render(mesh, az, el, mesh.len().div_ceil(3000))?;
                    candidates.push((iou(target, &mask), az, el));
                }
            }
            candidates.sort_by(|a, b| b.0.total_cmp(&a.0));
            let mut best = (-1., 0, 0);
            for (_, az, el) in candidates.into_iter().take(4) {
                let score = iou(target, &render(mesh, az, el, 1)?);
                if score > best.0 {
                    best = (score, az, el);
                }
            }
            (best.1, best.2)
        };
        let model = render(mesh, azimuth, elevation, 1)?;
        let score = iou(target, &model);
        ensure!(previous.is_some() || score >= 0.35, "Unreliable alignment");
        views.push(View {
            azimuth,
            elevation,
            iou: score,
        });
        let pixels: Vec<u8> = target
            .iter()
            .zip(model)
            .map(|(&a, b)| a as u8 + 2 * b as u8)
            .collect();
        overlays.push(STANDARD.encode(pixels));
    }
    let mean = views.iter().map(|v| v.iou).sum::<f64>() / 4.;
    let improved =
        previous.is_none_or(|old| mean > old.iter().map(|v| v.iou).sum::<f64>() / 4. + 1e-6);
    Ok(json!({"views":views,"mean":mean,"improved":improved,"overlays":overlays}))
}

async fn evaluate(req: Request) -> Result<Value> {
    let mut mesh = Vec::new();
    ensure!(
        (1..=100).contains(&req.doc.parts.len())
            && req.doc.sketches.len() <= 100
            && req
                .doc
                .parts
                .iter()
                .all(|p| super::list(&p["features"]).len() <= 32)
    );
    for i in 0..req.doc.parts.len() {
        let request = req
            .doc
            .request(i)
            .map_err(|_| anyhow::anyhow!("Invalid part"))?;
        let (data, start, _) = native_step::generate(serde_json::from_value(request)?)
            .await
            .map_err(|_| anyhow::anyhow!("Build failed"))?;
        let mut packet = Packet(data.get(start..).context("Missing mesh")?);
        ensure!(packet.word()? == 1);
        packet.node(0, &mut |t| {
            if mesh.len() <= 500_000 {
                mesh.push(t)
            }
        })?;
        ensure!(packet.0.is_empty() && mesh.len() <= 500_000);
    }
    ensure!(!mesh.is_empty());
    tokio::task::spawn_blocking(move || compare(&mesh, req.photos, req.previous)).await?
}

pub(crate) async fn compare_views(Json(req): Json<Request>) -> Result<Json<Value>, StatusCode> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = SLOTS
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    evaluate(req)
        .await
        .map(Json)
        .map_err(|_| StatusCode::UNPROCESSABLE_ENTITY)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unlabelled_views_freeze_pose_and_reject_equal_scores() {
        let mesh = [
            [[0., 0., 0.], [2., 0., 0.], [2., 0., 1.]],
            [[0., 0., 0.], [2., 0., 1.], [0., 0., 1.]],
        ];
        let mut rgb = vec![255; PIXELS * 3];
        for y in 40..88 {
            rgb[(y * N + 16) * 3..(y * N + 112) * 3].fill(0);
        }
        let photos = || {
            std::array::from_fn(|_| Photo {
                rgb: STANDARD.encode(&rgb),
                azimuth: None,
            })
        };
        let first = compare(&mesh, photos(), None).unwrap();
        assert!(first["mean"].as_f64().unwrap() > 0.95);
        let locked = serde_json::from_value(first["views"].clone()).unwrap();
        let same = compare(&mesh, photos(), Some(locked)).unwrap();
        assert_eq!(same["improved"], false);
        assert_eq!(first["views"], same["views"]);
    }

    #[test]
    fn rejects_empty_and_cropped_images() {
        let mut rgb = vec![255; PIXELS * 3];
        let photo = |rgb: &[u8]| Photo {
            rgb: STANDARD.encode(rgb),
            azimuth: None,
        };
        assert!(silhouette(&photo(&rgb)).is_err());
        rgb[..N * 3 * 10].fill(0);
        assert!(silhouette(&photo(&rgb)).is_err());
    }

    #[cfg(feature = "native-step")]
    #[tokio::test]
    #[ignore = "local four-photo benchmark"]
    async fn teapot_four_views() {
        let root = std::path::Path::new("target/test-reports/cad-3way");
        let snapshot: Value = serde_json::from_slice(
            &std::fs::read(root.join("result-mscad-spacesift.json")).unwrap(),
        )
        .unwrap();
        let mut doc = snapshot["doc"].clone();
        let photos = [20, 110, 200, 300]
            .into_iter()
            .enumerate()
            .map(|(i, az)| {
                let file = std::fs::File::open(root.join(format!("teapot/{}-goc{az}.png", i + 1)))
                    .unwrap();
                let mut reader = png::Decoder::new(std::io::BufReader::new(file))
                    .read_info()
                    .unwrap();
                let mut data = vec![0; reader.output_buffer_size().unwrap()];
                let info = reader.next_frame(&mut data).unwrap();
                assert_eq!(info.color_type, png::ColorType::Rgb);
                let (w, h) = (info.width as usize, info.height as usize);
                let mut rgb = data[..3].repeat(PIXELS);
                let height = N * h / w;
                for y in 0..height {
                    for x in 0..N {
                        let j = 3 * ((y + (N - height) / 2) * N + x);
                        let k = 3 * ((y * h / height) * w + x * w / N);
                        rgb[j..j + 3].copy_from_slice(&data[k..k + 3]);
                    }
                }
                json!({"rgb":STANDARD.encode(rgb),"azimuth":az})
            })
            .collect::<Vec<_>>();
        let handle = doc["parts"].as_array_mut().unwrap().remove(1);
        let score = |d: &Value, prev: &Value| {
            evaluate(
                serde_json::from_value(json!({"doc":d,"photos":photos,"previous":prev})).unwrap(),
            )
        };
        let before = score(&doc, &Value::Null).await.unwrap();
        for (view, angle) in before["views"]
            .as_array()
            .unwrap()
            .iter()
            .zip([20, 110, 200, 300])
        {
            assert_eq!(view["azimuth"], angle);
            assert_eq!(view["elevation"], 25, "{}", before["views"]);
        }
        doc["parts"].as_array_mut().unwrap().insert(1, handle);
        let after = score(&doc, &before["views"]).await.unwrap();
        println!(
            "before {} {} after {} {}",
            before["mean"], before["views"], after["mean"], after["views"]
        );
        assert_eq!(after["improved"], true);
        doc["parts"].as_array_mut().unwrap().remove(1);
        let worse = score(&doc, &after["views"]).await.unwrap();
        assert_eq!(worse["improved"], false);
        assert_eq!(worse["views"], before["views"]);
    }
}
