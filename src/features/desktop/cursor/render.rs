use windows_sys::Win32::Foundation::POINT;

const SCALE: i32 = 2;
pub(super) const SIZE: i32 = 28 * SCALE;
pub(super) const HOTSPOT: POINT = POINT { x: 9, y: 7 };
pub(super) const COLOR_SAMPLE: POINT = POINT { x: 23, y: 27 };
pub(super) const STROKE_RADIUS: f64 = 1.0;

type SvgPoint = (f64, f64);

pub(super) fn arrow_outline() -> Vec<SvgPoint> {
    let tip = (
        f64::from(HOTSPOT.x) / f64::from(SCALE),
        f64::from(HOTSPOT.y) / f64::from(SCALE),
    );
    let mut outline = vec![tip, (21.5, 14.2)];
    let append_cubic = |outline: &mut Vec<SvgPoint>, c1: SvgPoint, c2: SvgPoint, end: SvgPoint| {
        let start = outline[outline.len() - 1];
        for step in 1..=16 {
            let t = f64::from(step) / 16.0;
            let u = 1.0 - t;
            let cubic = |a: f64, b: f64, c: f64, d: f64| {
                u * u * u * a + 3.0 * u * u * t * b + 3.0 * u * t * t * c + t * t * t * d
            };
            outline.push((
                cubic(start.0, c1.0, c2.0, end.0),
                cubic(start.1, c1.1, c2.1, end.1),
            ));
        }
    };
    append_cubic(&mut outline, (22.4, 14.8), (22.1, 16.2), (21.0, 16.4));
    outline.extend([(14.4, 17.6), (10.6, 23.2)]);
    append_cubic(&mut outline, (10.0, 24.1), (8.6, 23.8), (8.4, 22.7));
    outline.push(tip);
    outline
}

pub(super) fn arrow_geometry(outline: &[SvgPoint], (x, y): SvgPoint) -> (bool, f64) {
    let mut inside = false;
    let mut distance_squared = f64::INFINITY;
    for (&(ax, ay), &(bx, by)) in outline.iter().zip(&outline[1..]) {
        let (dx, dy) = (bx - ax, by - ay);
        let (px, py) = (x - ax, y - ay);
        if (ay > y) != (by > y) && px < dx * py / dy {
            inside = !inside;
        }
        let t = ((px * dx + py * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
        distance_squared = distance_squared.min((px - dx * t).powi(2) + (py - dy * t).powi(2));
    }
    (inside, distance_squared)
}

pub(super) fn pixel_center(x: i32, y: i32) -> SvgPoint {
    (
        (f64::from(x) + 0.5) / f64::from(SCALE),
        (f64::from(y) + 0.5) / f64::from(SCALE),
    )
}

pub(super) fn gradient_color(t: f64) -> [u8; 3] {
    let t = t.clamp(0.0, 1.0);
    let middle = [0x6e_u8, 0x7b, 0xf2];
    let (start, end, fraction) = if t <= 0.55 {
        ([0x8c, 0xe0, 0xfa], middle, t / 0.55)
    } else {
        (middle, [0x55, 0x62, 0xe6], (t - 0.55) / (1.0 - 0.55))
    };
    std::array::from_fn(|i| {
        let a = f64::from(start[i]);
        (a + (f64::from(end[i]) - a) * fraction).round() as u8
    })
}

pub(super) fn gradient_at((x, y): SvgPoint) -> [u8; 3] {
    gradient_color(((x - 4.0) * 17.0 + (y - 3.0) * 20.0) / (17.0 * 17.0 + 20.0 * 20.0))
}

pub(super) fn render_cursor(pixels: &mut [u32]) {
    const SAMPLES: i32 = 4;
    let outline = arrow_outline();
    let mut coverage = vec![(0.0, 0.0); pixels.len()];
    let mut silhouette = vec![0.0; pixels.len()];
    for (i, (fill, stroke)) in coverage.iter_mut().enumerate() {
        let (x, y) = (i as i32 % SIZE, i as i32 / SIZE);
        for sy in 0..SAMPLES {
            for sx in 0..SAMPLES {
                let svg_coord = |pixel, sample| {
                    (f64::from(pixel) + (f64::from(sample) + 0.5) / f64::from(SAMPLES))
                        / f64::from(SCALE)
                };
                let point = (svg_coord(x, sx), svg_coord(y, sy));
                let (inside, distance_squared) = arrow_geometry(&outline, point);
                // Nét viền trắng phủ lên phần tô tại từng mẫu.
                if distance_squared <= STROKE_RADIUS * STROKE_RADIUS {
                    *stroke += 1.0;
                } else if inside {
                    *fill += 1.0;
                }
            }
        }
        *fill /= f64::from(SAMPLES * SAMPLES);
        *stroke /= f64::from(SAMPLES * SAMPLES);
        silhouette[i] = *fill + *stroke;
    }

    let sigma = 1.2 * f64::from(SCALE);
    let radius = (3.0 * sigma).ceil() as i32;
    let mut kernel: Vec<_> = (-radius..=radius)
        .map(|offset| (-0.5 * (f64::from(offset) / sigma).powi(2)).exp())
        .collect();
    let weight_sum: f64 = kernel.iter().sum();
    for weight in &mut kernel {
        *weight /= weight_sum;
    }
    let offsets = || (-radius..=radius).zip(&kernel);
    let shift = (1.5 * f64::from(SCALE)) as i32;
    let mut horizontal = vec![0.0_f64; pixels.len()];
    for (i, blurred) in horizontal.iter_mut().enumerate() {
        let (x, y) = (i as i32 % SIZE, i as i32 / SIZE);
        *blurred = offsets()
            .filter(|&(dx, _)| (0..SIZE).contains(&(x + dx)))
            .map(|(dx, weight)| silhouette[(y * SIZE + x + dx) as usize] * weight)
            .sum();
    }
    for (i, pixel) in pixels.iter_mut().enumerate() {
        let (x, y) = (i as i32 % SIZE, i as i32 / SIZE);
        let (fill, stroke) = coverage[i];
        let shadow: f64 = offsets()
            .map(|(dy, weight)| (y - shift + dy, weight))
            .filter(|&(row, _)| (0..SIZE).contains(&row))
            .map(|(row, weight)| horizontal[(row * SIZE + x) as usize] * weight)
            .sum();
        let shadow_alpha = shadow * 0.28 * (1.0 - silhouette[i]);
        let [r, g, b] = gradient_at(pixel_center(x, y));
        let channel = |fill_color, shadow_color| {
            (fill * f64::from(fill_color)
                + stroke * 255.0
                + shadow_alpha * f64::from(shadow_color))
            .round() as u32
        };
        let alpha = ((silhouette[i] + shadow_alpha) * 255.0).round() as u32;
        *pixel = (alpha << 24)
            | (channel(r, 0x0f) << 16)
            | (channel(g, 0x17) << 8)
            | channel(b, 0x2a);
    }
}
