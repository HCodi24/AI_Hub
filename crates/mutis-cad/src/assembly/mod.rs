//! Encode a rigid transform in mm and XYZW quaternion order.
pub fn append_transform(p: &mut Vec<f64>, transform: Option<[f64; 7]>) -> Option<()> {
    if let Some(t) = transform {
        if !t.iter().all(|v| v.abs() <= 1e7)
            || (t[3..].iter().map(|x| x * x).sum::<f64>() - 1.).abs() > 1e-7
        {
            return None;
        }
        p.extend([14., 0., 0., 0.]);
        p.extend(t);
    }
    Some(())
}
