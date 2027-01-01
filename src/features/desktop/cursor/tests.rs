use super::*;
use super::render::{arrow_geometry, arrow_outline, gradient_color, pixel_center, render_cursor, COLOR_SAMPLE, SIZE, STROKE_RADIUS};

#[test]
fn preview_stays_in_the_target_window() {
    let area = RECT { left: 1200, top: 40, right: 2000, bottom: 720 };
    let center = window_center(area, POINT { x: 1730, y: 60 }).unwrap();
    assert_eq!((center.x, center.y), (1600, 380));
    assert!(matches!(
        window_center(area, POINT { x: 1199, y: 60 }),
        Err(DesktopError::StaleRef)
    ));
}

#[test]
fn glide_ends_on_target_and_bends_slightly() {
    let (from, to) = (POINT { x: 100, y: 100 }, POINT { x: 500, y: 100 });
    let (start, end, middle) = (glide(from, to, 0.0), glide(from, to, 1.0), glide(from, to, 0.5));
    assert_eq!((start.x, start.y, end.x, end.y), (100, 100, 500, 100));
    assert_eq!(middle.x, 300);
    assert!((115..=125).contains(&middle.y), "bend {}", middle.y);
    assert_eq!(travel_time(from, from), Duration::from_millis(250));
    assert_eq!(travel_time(from, to), Duration::from_millis(450));
    assert_eq!(travel_time(from, POINT { x: 3000, y: 100 }), Duration::from_millis(700));
}

#[test]
fn idle_bob_settles_first_and_stays_within_three_pixels() {
    let at = POINT { x: 50, y: 50 };
    let still = idle_position(at, Duration::from_millis(500));
    assert_eq!((still.x, still.y), (50, 50));
    let peak = idle_position(at, Duration::from_millis(600 + 400));
    assert_eq!((peak.x, peak.y), (50, 53));
    for ms in (600..5000).step_by(37) {
        assert!((idle_position(at, Duration::from_millis(ms)).y - 50).abs() <= 3);
    }
}

#[test]
fn screen_sample_is_clear_of_the_stroke() {
    let outline = arrow_outline();
    for (dx, dy) in [(0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)] {
        let point = pixel_center(COLOR_SAMPLE.x + dx, COLOR_SAMPLE.y + dy);
        let (inside, distance_squared) = arrow_geometry(&outline, point);
        assert!(inside && distance_squared >= (STROKE_RADIUS + 3.0).powi(2));
    }
}

#[test]
fn gradient_matches_the_svg_stops() {
    assert_eq!(gradient_color(0.0), [0x8c, 0xe0, 0xfa]);
    assert_eq!(gradient_color(0.55), [0x6e, 0x7b, 0xf2]);
    assert_eq!(gradient_color(1.0), [0x55, 0x62, 0xe6]);
}

#[test]
fn rendered_arrow_has_an_opaque_fill_and_a_transparent_corner() {
    let mut pixels = vec![0; (SIZE * SIZE) as usize];
    render_cursor(&mut pixels);
    assert_eq!(
        pixels[(COLOR_SAMPLE.y * SIZE + COLOR_SAMPLE.x) as usize] >> 24,
        255
    );
    assert_eq!(pixels[((SIZE - 1) * SIZE) as usize] >> 24, 0);
}
