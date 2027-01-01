use super::*;
use anyhow::{ensure, Context, Result};
pub(crate) mod views;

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
    pub(crate) fn locked(raw: &Value, part: uuid::Uuid) -> Result<Self> {
        let mut v = raw.clone();
        let kind = v
            .as_object_mut()
            .context("Invalid contour")?
            .remove("kind")
            .context("Missing contour kind")?;
        ensure!(v.get("part").is_none(), "Unexpected contour part");
        let essential=v.as_object_mut().context("Invalid contour")?.remove("essential");
        ensure!(essential.as_ref().is_none_or(Value::is_boolean),"Invalid contour priority");
        let shape_step=v.as_object_mut().context("Invalid contour")?.remove("shapeStep");
        ensure!(shape_step.as_ref().is_none_or(|s|s.as_u64().is_some_and(|n|n<=32)),"Invalid contour shapeStep");
        ensure!(
            matches!(
                kind.as_str(),
                Some("inclined" | "curve" | "taper" | "step" | "asymmetric" | "straight")
            ),
            "Invalid contour kind"
        );
        v["part"] = json!(part);
        let t = Self::parse(v, 5)?;
        if kind == "inclined" || kind == "taper" {
            ensure!(
                (t.samples[0][1] - t.samples.last().unwrap()[1]).abs() >= 0.005,
                "Missing measurable slope in original samples"
            );
        }
        if essential==Some(json!(true)) {
            let original:Vec<_>=t.samples.iter().map(|p|p[1]).collect();
            t.check_shape(kind.as_str().unwrap(),&original)?;
        }
        Ok(t)
    }

    // Test presence and direction independently of the accuracy of a photo
    // estimate. A nearly flat remnant must not count as an intact transition.
    fn check_shape(&self,kind:&str, edge:&[f64])->Result<()> {
        let last=edge.len()-1;
        let pos=|i:usize|self.samples[i][1];
        let retained=|expected:f64,actual:f64| actual*expected.signum() >= expected.abs()*0.25;
        if matches!(kind,"inclined"|"taper") {
            ensure!(retained(pos(last)-pos(0),edge[last]-edge[0]),
                "Mất hoặc đảo chiều nghiêng");
            return Ok(());
        }
        // Signed deviation from the chord distinguishes a bow or step from
        // a straight ramp with identical end points.
        let mut relief=(0.0_f64,0.0);
        for i in 1..last {
            let t=(self.samples[i][0]-self.samples[0][0])/(self.samples[last][0]-self.samples[0][0]);
            let expected=pos(i)-pos(0)-t*(pos(last)-pos(0));
            if expected.abs()>relief.0.abs() {
                relief=(expected,edge[i]-edge[0]-t*(edge[last]-edge[0]));
            }
        }
        if kind=="asymmetric" && relief.0.abs()<0.005 {
            relief=(pos(last)-pos(0),edge[last]-edge[0]);
        }
        ensure!(relief.0.abs()>=0.005,"Thiếu mốc thể hiện đặc trưng trên ảnh gốc");
        ensure!(retained(relief.0,relief.1),"Mất hoặc đảo chiều đặc trưng tại đường bao");
        if kind=="step" {
            let i=(1..=last).max_by(|&a,&b|(pos(a)-pos(a-1)).abs().total_cmp(&(pos(b)-pos(b-1)).abs())).unwrap();
            ensure!(retained(pos(i)-pos(i-1),edge[i]-edge[i-1]),"Mất chuyển tiếp bậc");
        }
        Ok(())
    }

    pub(crate) fn parse(value: Value, count: u8) -> Result<Self> {
        let t: Self = serde_json::from_value(value)?;
        ensure!(
            (1..=usize::from(count)).contains(&t.photo),
            "Invalid original photo"
        );
        ensure!(
            matches!(t.plane.as_str(), "XY" | "XZ" | "YZ" | "YX" | "ZX" | "ZY")
                && matches!(t.side.as_str(), "min" | "max"),
            "Invalid projection"
        );
        ensure!(
            (3..=16).contains(&t.samples.len())
                && t.samples
                    .iter()
                    .all(|[h, x]| (0.0..1.0).contains(h) && *h > 0. && (0.0..=1.0).contains(x))
                && t.samples
                    .windows(2)
                    .all(|w| w[1][0] - w[0][0] >= 0.01 - 1e-10),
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
        let edge = self.project(data.get(start..).context("Missing mesh")?, &metrics)?;
        Ok(edge
            .iter()
            .zip(&self.samples)
            .map(|(x, [_, target])| (x - target).abs())
            .collect())
    }

    fn axes(&self) -> (usize, usize) {
        match self.plane.as_str() {
            "XY" => (0, 1),
            "XZ" => (0, 2),
            "YX" => (1, 0),
            "ZX" => (2, 0),
            "ZY" => (2, 1),
            _ => (1, 2),
        }
    }

    fn project(&self, packet: &[u8], metrics: &[f64]) -> Result<Vec<f64>> {
        let (u, v) = self.axes();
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
        let mut mesh = Packet(packet);
        ensure!(mesh.word()? == 1, "Unknown mesh version");
        let mut edge_hit = |a: [f64;3], b: [f64;3]| {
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
        };
        mesh.node(0, &mut |[a,b,c]| {
            edge_hit(a,b);
            edge_hit(b,c);
            edge_hit(c,a);
        })?;
        ensure!(
            mesh.0.is_empty() && edge.iter().all(|x| x.is_finite()),
            "Missing projected contour"
        );
        Ok(edge)
    }

    fn check(&self, edge: &[f64], bounds: &[f64]) -> Result<()> {
        let (u, v) = self.axes();
        let w = bounds[u + 3] - bounds[u];
        let h = bounds[v + 3] - bounds[v];
        let pos = |i: usize| self.samples[i][1];
        let last = edge.len() - 1;
        let angle = |dx: f64| {
            (dx * w)
                .atan2((self.samples[last][0] - self.samples[0][0]) * h)
                .to_degrees()
        };
        let expected = angle(pos(last) - pos(0));
        let actual = angle(edge[last] - edge[0]);
        ensure!(
            (expected - actual).abs() <= 3.,
            "Góc so với trục {} dự kiến {:.2}°, thực tế {:.2}°",
            &self.plane[1..],
            expected,
            actual
        );
        // Bound every anchor, then check the signed relief between anchors.
        // A shallow step or bow can disappear inside the absolute tolerance.
        for i in 0..edge.len() {
            if i > 0 && i < last {
                let fraction = (self.samples[i][0] - self.samples[0][0])
                    / (self.samples[last][0] - self.samples[0][0]);
                let bow = pos(i) - pos(0) - fraction * (pos(last) - pos(0));
                let measured = edge[i] - edge[0] - fraction * (edge[last] - edge[0]);
                ensure!(
                    bow.abs() < 0.005 || (measured - bow).abs() <= 0.5 * bow.abs(),
                    "Mốc {} mất độ cong hoặc bậc, dự kiến {:.2} mm, thực tế {:.2} mm",
                    i + 1,
                    bow * w,
                    measured * w
                );
            }
            let error = (edge[i] - pos(i)).abs();
            ensure!(
                error <= 0.02,
                "Mốc {} lệch {:.2} mm, góc so với trục {} dự kiến {:.2}°, thực tế {:.2}°",
                i + 1,
                error * w,
                &self.plane[1..],
                expected,
                actual
            );
            for j in 0..i {
                let delta = pos(i) - pos(j);
                if delta.abs() >= 0.005 {
                    ensure!(
                        ((edge[i] - edge[j]) - delta).abs() <= 0.4 * delta.abs(),
                        "Biên dạng thay đổi giữa mốc {} và {}, dự kiến {:.2} mm, thực tế {:.2} mm",
                        j + 1,
                        i + 1,
                        delta * w,
                        (edge[i] - edge[j]) * w
                    );
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug)]
pub(super) struct ProfileError {
    pub(super) message: String,
    pub(super) step: Option<u64>,
    pub(super) lock_index: Option<usize>,
    pub(super) error_mm: Option<f64>,
}

impl ProfileError {
    fn from_err(err: anyhow::Error, lock: Option<&Value>, lock_index: Option<usize>, error_mm: Option<f64>) -> Self {
        Self {
            message: format!("{err:#}"),
            step: lock.and_then(|l| l.get("shapeStep")).and_then(Value::as_u64),
            lock_index,
            error_mm: error_mm.filter(|v| v.is_finite() && *v >= 0.0),
        }
    }
}

pub(super) fn verify_mesh(part: &Value, packet: &[u8], bounds: &[f64]) -> Result<Vec<(String,f64)>,ProfileError> {
    let mut scores=Vec::new();
    let Some(raw) = part.get("profileLocks") else {
        return Ok(scores);
    };
    let locks = raw.as_array()
        .context("Invalid photo contours")
        .map_err(|e| ProfileError::from_err(e, None, None, None))?;
    if !(1..=10).contains(&locks.len()) || bounds.len() < 6 {
        return Err(ProfileError::from_err(anyhow::anyhow!("Invalid photo contours"), None, None, None));
    }
    for (idx, lock) in locks.iter().enumerate() {
        let t = Target::locked(lock, uuid::Uuid::nil())
            .map_err(|e| ProfileError::from_err(e, Some(lock), Some(idx), None))?;
        let context = || {
            format!(
                "Ảnh {} · {} {} · {}",
                t.photo, t.plane, t.side, lock["kind"]
            )
        };
        let edge = t.project(packet, bounds).with_context(context)
            .map_err(|e| ProfileError::from_err(e, Some(lock), Some(idx), None))?;
        let warning=t.check(&edge,bounds).err().map(|e|format!("{} · {e}",context())).unwrap_or_default();
        let (u, _) = t.axes();
        let w = bounds[u + 3] - bounds[u];
        let deviation=edge.iter().zip(&t.samples).map(|(x,[_,y])|(x-y).abs()).fold(0.,f64::max);
        if lock["essential"]==true {
            t.check_shape(lock["kind"].as_str().unwrap(),&edge)
                .with_context(|| if warning.is_empty(){context()}else{warning.clone()})
                .map_err(|e| ProfileError::from_err(e, Some(lock), Some(idx), Some(deviation * w)))?;
        }
        scores.push((warning,deviation));
    }
    Ok(scores)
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

#[test]
fn shape_loss_is_distinct_from_photo_error() {
    let raw=json!({"photo":2,"kind":"inclined","plane":"YZ","side":"min","essential":true,
        "samples":[[0.1,0.18],[0.5,0.09],[0.9,0.]]});
    let t=Target::locked(&raw,uuid::Uuid::nil()).unwrap();
    let bounds=[0.,0.,0.,320.,400.,150.];
    for slope in [0.,0.001,-0.18] {
        assert!(t.check_shape("inclined",&[0.18,0.09,0.18-slope]).is_err());
    }
    for deg in [29_f64,22.] {
        let dx=deg.to_radians().tan()*120./400.;
        let measured=[dx,dx/2.,0.];
        assert!(t.check_shape("inclined",&measured).is_ok());
        assert_eq!(t.check(&measured,&bounds).is_ok(),deg==29.);
    }
}

#[test]
fn preserves_signed_contours_and_transitions() {
    for (kind, x) in [
        ("inclined", [0.01, 0.02, 0.03]),
        ("taper", [0.03, 0.02, 0.01]),
        ("curve", [0.1, 0.115, 0.1]),
        ("step", [0.1, 0.1, 0.12]),
        ("asymmetric", [0.04, 0.06, 0.05]),
    ] {
        let lock = json!({"photo":1,"kind":kind,"plane":"ZY","side":"max",
            "samples":[[0.1,x[0]],[0.5,x[1]],[0.9,x[2]]]});
        let target = Target::locked(&lock, uuid::Uuid::nil()).unwrap();
        let bounds = [0., 0., 0., 320., 400., 170.];
        assert!(target.check(&x, &bounds).is_ok());
        target.check_shape(kind,&x).unwrap();
        assert!(target.check_shape(kind,&[x[0];3]).is_err());
        if matches!(kind,"step"|"curve") {
            assert!(target.check_shape(kind,&[x[0],(x[0]+x[2])/2.,x[2]]).is_err());
        }
        assert!(target.check(&[x[0]; 3], &bounds).is_err(), "{kind}");
    }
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
    fn node(&mut self, depth: usize, triangle: &mut impl FnMut([[f64; 3];3])) -> Result<()> {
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
                    triangle(vertices);
                }
            }
        }
        for _ in 0..self.word()? {
            self.node(depth + 1, triangle)?;
        }
        Ok(())
    }
}
