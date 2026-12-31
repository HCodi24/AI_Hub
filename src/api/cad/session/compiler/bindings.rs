use super::*;

#[derive(Default)]
pub(super) struct Bindings {
    pub(super) vars: Map<String, V>,
    pub(super) old: HashMap<(String, String), V>,
    pub(super) next: Vec<V>,
    pub(super) touched: HashSet<String>,
}
impl Bindings {
    pub(super) fn resolve(
        &mut self,
        v: &mut V,
        id: &str,
        path: &str,
        index: usize,
        existing: bool,
    ) -> Result<()> {
        ensure!(path.len() <= 100, "Invalid binding path");
        match v {
            V::Object(obj) => {
                for (key, child) in obj {
                    // Display labels are never parameter expressions.
                    if path.is_empty() && key == "name" {
                        continue;
                    }
                    ensure!(
                        key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                            && !matches!(key.as_str(), "__proto__" | "prototype" | "constructor"),
                        "Invalid field"
                    );
                    let name = if path.is_empty() {
                        key.clone()
                    } else {
                        format!("{path}.{key}")
                    };
                    self.resolve(child, id, &name, index, existing)?;
                }
            }
            V::Array(a) => {
                for (i, child) in a.iter_mut().enumerate() {
                    self.resolve(child, id, &format!("{path}.{i}"), index, existing)?
                }
            }
            _ => {
                let (expr, i) = if existing {
                    let Some(b) = self.old.get(&(id.to_owned(), path.to_owned())) else {
                        return Ok(());
                    };
                    if !v.is_number() || v.as_f64() != b["last"].as_f64() {
                        return Ok(());
                    }
                    (
                        b["expression"].as_str().context("Binding")?,
                        b["index"].as_u64().context("Index")? as usize,
                    )
                } else if let Some(expr) = v.as_str().filter(|x| x.starts_with('=')) {
                    (expr, index)
                } else {
                    return Ok(());
                };
                let n = evaluate(expr, &self.vars, i)?;
                if existing && Some(n) != v.as_f64() {
                    self.touched.insert(id.into());
                }
                ensure!(self.next.len() < 3000, "Too many bindings");
                self.next
                    .push(json!({"id":id,"field":path,"expression":expr,"index":i,"last":n}));
                *v = if n.fract() == 0.0 {
                    json!(n as i64)
                } else {
                    json!(n)
                };
            }
        }
        Ok(())
    }
}
