use super::*;
use anyhow::{ensure, Context, Result};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    photo: usize,
    part: uuid::Uuid,
    plane: String,
    side: String,
    samples: Vec<[f64; 2]>,
}

impl Target {
    pub(crate) fn parse(value: Value, count: u8) -> Result<Self> {
        let t: Self = serde_json::from_value(value)?;
        ensure!(
            (1..=usize::from(count)).contains(&t.photo),
            "Invalid original photo"
        );
        ensure!(
            matches!(t.plane.as_str(), "XY" | "XZ" | "YZ")
                && matches!(t.side.as_str(), "min" | "max"),
            "Invalid projection"
        );
        ensure!(
            (3..=16).contains(&t.samples.len())
                && t.samples
                    .iter()
                    .all(|[h, x]| (0.0..1.0).contains(h) && *h > 0. && (0.0..=1.0).contains(x))
                && t.samples.windows(2).all(|w| w[1][0] - w[0][0] >= 0.01),
            "Expected 3–16 ordered visible outline samples"
        );
        Ok(t)
    }

    pub(crate) async fn measure(&self, doc: &Value) -> Result<Vec<f64>> {
        let input: Input = serde_json::from_value(
            json!({"parts":doc["parts"], "sketches":list(&doc["sketches"]), "bindings":list(&doc["bindings"])}),
        )?;
        let i = input
            .parts
            .iter()
            .position(|p| p["id"] == self.part.to_string())
            .context("Unknown outline part")?;
        let request = input
            .request(i)
            .map_err(|_| anyhow::anyhow!("Invalid outline part"))?;
        let (data, start, metrics) = native_step::generate(serde_json::from_value(request)?)
            .await
            .map_err(|_| anyhow::anyhow!("Cannot build outline part"))?;
        let (u, v) = match self.plane.as_str() {
            "XY" => (0, 1),
            "XZ" => (0, 2),
            _ => (1, 2),
        };
        let w = metrics[u + 3] - metrics[u];
        let h = metrics[v + 3] - metrics[v];
        ensure!(w > 1e-6 && h > 1e-6, "Empty projection");
        let low = self.side == "min";
        let mut edge = vec![
            if low {
                f64::INFINITY
            } else {
                f64::NEG_INFINITY
            };
            self.samples.len()
        ];
        // Intersect projected triangle edges with each scan line, including
        // long straight sides where there are no vertices at the sample height.
        let mut mesh = Packet(data.get(start..).context("Missing mesh")?);
        ensure!(mesh.word()? == 1, "Unknown mesh version");
        mesh.node(0, &mut |a, b| {
            let y0 = (a[v] - metrics[v]) / h;
            let y1 = (b[v] - metrics[v]) / h;
            if y0 == y1 {
                return;
            }
            for (x, [y, _]) in edge.iter_mut().zip(&self.samples) {
                let f = (y - y0) / (y1 - y0);
                if (0.0..=1.0).contains(&f) {
                    let hit = (a[u] + f * (b[u] - a[u]) - metrics[u]) / w;
                    *x = if low { x.min(hit) } else { x.max(hit) };
                }
            }
        })?;
        ensure!(
            mesh.0.is_empty() && edge.iter().all(|x| x.is_finite()),
            "Missing projected contour"
        );
        Ok(edge
            .iter()
            .zip(&self.samples)
            .map(|(x, [_, target])| (x - target).abs())
            .collect())
    }
}

pub(crate) async fn compare(old: &Value, new: &Value, evidence: Value, count: u8) -> Result<Value> {
    let target = Target::parse(evidence, count)?;
    let before = target.measure(old).await?;
    let after = target.measure(new).await?;
    let mean = |xs: &[f64]| xs.iter().sum::<f64>() / xs.len() as f64;
    let (a, b) = (mean(&before), mean(&after));
    // Ignore sub-percent noise and protect anchors outside the edited region.
    ensure!(
        a - b >= 0.005 && before.iter().zip(&after).all(|(x, y)| *y <= x + 0.01),
        "Sai lệch trung bình {:.2}% → {:.2}%.",
        a * 100.,
        b * 100.
    );
    Ok(json!({"photo":target.photo,"plane":target.plane,"before":a,"after":b}))
}

// Native STEP mesh stream, same layout as web/public/native-step.js.
struct Packet<'a>(&'a [u8]);
impl<'a> Packet<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n).context("Truncated mesh")?;
        self.0 = b;
        Ok(a)
    }
    fn word(&mut self) -> Result<usize> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into()?) as usize)
    }
    fn name(&mut self) -> Result<()> {
        let n = self.word()?;
        self.take(n.next_multiple_of(4))?;
        Ok(())
    }
    fn color(&mut self) -> Result<()> {
        if self.word()? != 0 {
            self.take(24)?;
        }
        Ok(())
    }
    fn node(&mut self, depth: usize, edge: &mut impl FnMut([f64; 3], [f64; 3])) -> Result<()> {
        ensure!(depth <= 128, "Mesh depth");
        self.name()?;
        while self.word()? != 0 {
            self.name()?;
            self.color()?;
            while self.word()? != 0 {
                self.color()?;
                let (p, n, t) = (self.word()?, self.word()?, self.word()?);
                ensure!(p % 12 == 0 && n % 12 == 0 && t % 12 == 0, "Invalid face");
                let points = self.take(p)?;
                self.take(n)?;
                for tri in self.take(t)?.chunks_exact(12) {
                    let mut vertices = [[0.; 3]; 3];
                    for (point, index) in vertices.iter_mut().zip(tri.chunks_exact(4)) {
                        let start = u32::from_le_bytes(index.try_into()?) as usize * 12;
                        let xyz = points.get(start..start + 12).context("Invalid index")?;
                        for (x, b) in point.iter_mut().zip(xyz.chunks_exact(4)) {
                            *x = f32::from_le_bytes(b.try_into()?) as f64;
                        }
                    }
                    let [a, b, c] = vertices;
                    edge(a, b);
                    edge(b, c);
                    edge(c, a);
                }
            }
        }
        for _ in 0..self.word()? {
            self.node(depth + 1, edge)?;
        }
        Ok(())
    }
}
