use std::f64::consts::{PI, TAU};

use crate::{Geometry, Motion, Plane, Point, SampleError};

const EPS: f64 = 1e-9;

fn directed_sweep(from: [f64; 2], to: [f64; 2], clockwise: bool) -> f64 {
    let a = from[1].atan2(from[0]);
    let b = to[1].atan2(to[0]);
    if clockwise {
        -(a - b).rem_euclid(TAU)
    } else {
        (b - a).rem_euclid(TAU)
    }
}

pub(crate) fn geometry(
    start: Point,
    end: Point,
    plane: Plane,
    clockwise: bool,
    offsets: [Option<f64>; 3],
    radius: Option<f64>,
) -> Result<Geometry, &'static str> {
    let [u, v, normal] = plane.axes();
    if offsets[normal].is_some() || (radius.is_some() && offsets.iter().any(Option::is_some)) {
        return Err("invalidArcWords");
    }
    let chord = [end[u] - start[u], end[v] - start[v]];
    let distance = chord[0].hypot(chord[1]);
    let (offset, sweep) = if let Some(signed_radius) = radius {
        let r = signed_radius.abs();
        if distance <= EPS || r <= EPS || distance > 2.0 * r + EPS {
            return Err("invalidArcRadius");
        }
        let half = distance / 2.0;
        let height = ((r - half).max(0.0) * (r + half)).sqrt();
        let side = if clockwise == (signed_radius < 0.0) {
            1.0
        } else {
            -1.0
        };
        let offset = [
            chord[0] / 2.0 - side * chord[1] / distance * height,
            chord[1] / 2.0 + side * chord[0] / distance * height,
        ];
        let sweep = directed_sweep(
            [-offset[0], -offset[1]],
            [chord[0] - offset[0], chord[1] - offset[1]],
            clockwise,
        );
        (offset, sweep)
    } else {
        let offset = [offsets[u].unwrap_or(0.0), offsets[v].unwrap_or(0.0)];
        let r0 = offset[0].hypot(offset[1]);
        let r1 = (chord[0] - offset[0]).hypot(chord[1] - offset[1]);
        if r0 <= EPS || (r0 - r1).abs() > 0.005 {
            return Err("invalidArcRadius");
        }
        let sweep = if distance <= EPS {
            if clockwise {
                -TAU
            } else {
                TAU
            }
        } else {
            directed_sweep(
                [-offset[0], -offset[1]],
                [chord[0] - offset[0], chord[1] - offset[1]],
                clockwise,
            )
        };
        (offset, sweep)
    };
    if !sweep.is_finite() || sweep.abs() <= f64::EPSILON {
        return Err("invalidArcRadius");
    }
    let mut center = start;
    center[u] += offset[0];
    center[v] += offset[1];
    Ok(Geometry::Arc {
        plane,
        center_mm: center,
        sweep_rad: sweep,
    })
}

pub(crate) fn sample(
    motion: &Motion,
    tolerance: f64,
    max_segments: usize,
) -> Result<Vec<Point>, SampleError> {
    if !tolerance.is_finite() || tolerance <= 0.0 {
        return Err(SampleError::InvalidTolerance);
    }
    if max_segments == 0 {
        return Err(SampleError::SegmentLimit);
    }
    let Geometry::Arc {
        plane,
        center_mm,
        sweep_rad,
    } = motion.geometry
    else {
        return Ok(vec![motion.start_mm, motion.end_mm]);
    };
    let [u, v, normal] = plane.axes();
    let from = [
        motion.start_mm[u] - center_mm[u],
        motion.start_mm[v] - center_mm[v],
    ];
    let radius = from[0].hypot(from[1]);
    let end_radius = (motion.end_mm[u] - center_mm[u]).hypot(motion.end_mm[v] - center_mm[v]);
    let radial_error = (end_radius - radius).abs();
    if tolerance <= radial_error {
        return Err(SampleError::InvalidTolerance);
    }
    // Stable sagitta inversion near zero. Reserve tolerance for accepted input rounding.
    let step = (4.0
        * ((tolerance - radial_error) / (2.0 * radius))
            .sqrt()
            .min(1.0)
            .asin())
    .min(PI / 2.0);
    let count = (sweep_rad.abs() / step).ceil();
    if !count.is_finite() || count > max_segments.min(1_000_000) as f64 || count < 1.0 {
        return Err(SampleError::SegmentLimit);
    }
    let segments = count as usize;
    let angle = from[1].atan2(from[0]);
    let mut points = Vec::with_capacity(segments + 1);
    points.push(motion.start_mm);
    for i in 1..segments {
        let t = i as f64 / count;
        let (sin, cos) = (angle + t * sweep_rad).sin_cos();
        let mut point = center_mm;
        point[u] += radius * cos;
        point[v] += radius * sin;
        point[normal] =
            motion.start_mm[normal] + t * (motion.end_mm[normal] - motion.start_mm[normal]);
        points.push(point);
    }
    points.push(motion.end_mm);
    Ok(points)
}
