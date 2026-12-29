//! Write the root tree over the selected, already renumbered STEP B-reps.
use axum::{http::StatusCode, Json};
use serde::Deserialize;
use std::fmt::Write;
const BAD: StatusCode = StatusCode::UNPROCESSABLE_ENTITY;
#[derive(Deserialize, Copy, Clone)]
struct Root {
    product: u32,
    representation: u32,
    context: u32,
    application: u32,
}
#[derive(Deserialize)]
struct File {
    name: String,
    group: Option<String>,
}
#[derive(Deserialize)]
struct Assembly {
    name: String,
    files: Vec<File>,
}
#[derive(Deserialize)]
pub(crate) struct Input {
    schema: String,
    sections: Vec<String>,
    offset: u32,
    roots: Vec<Vec<Root>>,
    assembly: Option<Assembly>,
    date: String,
}
fn literal(s: &str) -> String {
    let mut result = String::from("'");
    for c in s.encode_utf16() {
        match c {
            39 => result.push_str("''"),
            32..=126 if c != 92 => result.push(c as u8 as char),
            _ => {
                let _ = write!(result, "\\X2\\{c:04X}\\X0\\");
            }
        }
    }
    result.push('\'');
    result
}
struct Writer {
    data: String,
    next: u32,
    origin: u32,
    app: u32,
    ctx: u32,
}
impl Writer {
    fn add(&mut self, s: String) -> u32 {
        let id = self.next;
        self.next += 1;
        let _ = writeln!(self.data, "#{id}={s};");
        id
    }
    fn parent(&mut self, name: &str, items: &[Root]) -> Root {
        let label = literal(name);
        let (app, ctx) = (self.app, self.ctx);
        let pc = self.add(format!("PRODUCT_CONTEXT('',#{app},'mechanical')"));
        let dc = self.add(format!(
            "PRODUCT_DEFINITION_CONTEXT('part definition',#{app},'design')"
        ));
        let item = self.add(format!("PRODUCT({label},{label},'',(#{pc}))"));
        self.add(format!(
            "PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#{item}))"
        ));
        let form = self.add(format!("PRODUCT_DEFINITION_FORMATION('','',#{item})"));
        let product = self.add(format!("PRODUCT_DEFINITION('design','',#{form},#{dc})"));
        let shape = self.add(format!("PRODUCT_DEFINITION_SHAPE('','',#{product})"));
        let axis = |w: &mut Self| {
            w.add(format!(
                "AXIS2_PLACEMENT_3D('',#{},#{},#{})",
                w.origin,
                w.origin + 1,
                w.origin + 2
            ))
        };
        let base = axis(self);
        let positions: Vec<_> = items.iter().map(|_| axis(self)).collect();
        let mut refs = format!("#{base}");
        for id in &positions {
            let _ = write!(refs, ",#{id}");
        }
        let representation = self.add(format!("SHAPE_REPRESENTATION('',({refs}),#{ctx})"));
        self.add(format!(
            "SHAPE_DEFINITION_REPRESENTATION(#{shape},#{representation})"
        ));
        for (r, pos) in items.iter().zip(positions) {
            let usage = self.add(format!(
                "NEXT_ASSEMBLY_USAGE_OCCURRENCE('{}','','',#{product},#{},$)",
                self.next, r.product
            ));
            let link = self.add(format!("PRODUCT_DEFINITION_SHAPE('Placement','',#{usage})"));
            let tr = self.add(format!("ITEM_DEFINED_TRANSFORMATION('','',#{base},#{pos})"));
            let rel=self.add(format!("(REPRESENTATION_RELATIONSHIP('','',#{},#{representation}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#{tr}) SHAPE_REPRESENTATION_RELATIONSHIP())",r.representation));
            self.add(format!(
                "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#{rel},#{link})"
            ));
        }
        Root {
            product,
            representation,
            context: ctx,
            application: app,
        }
    }
}
fn write(input: Input) -> Result<String, StatusCode> {
    let Input {
        schema,
        sections,
        offset,
        roots,
        assembly,
        date,
    } = input;
    if sections.is_empty()
        || sections.len() > 1000
        || offset == 0
        || offset > 2_147_000_000
        || schema.is_empty()
        || !schema
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        || date.len() > 32
    {
        return Err(BAD);
    }
    let name = assembly.as_ref().map_or("Assembly", |a| a.name.as_str());
    if name.len() > 1024 {
        return Err(BAD);
    }
    let mut data=format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('MutiS'),'2;1');\nFILE_NAME({},{},('MutiS'),('MutiS'),'MutiS','MutiS','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n",literal(&format!("{name}.step")),literal(&date));
    for section in &sections {
        data.push_str(section);
        data.push('\n');
    }
    if let Some(a) = assembly {
        if a.files.len() != sections.len()
            || roots.len() != sections.len()
            || roots.iter().any(Vec::is_empty)
            || roots.iter().map(Vec::len).sum::<usize>() > 50000
        {
            return Err(BAD);
        }
        let first = roots[0][0];
        let mut w = Writer {
            data,
            next: offset,
            app: first.application,
            ctx: first.context,
            origin: offset,
        };
        w.add("CARTESIAN_POINT('',(0.,0.,0.))".into());
        w.add("DIRECTION('',(0.,0.,1.))".into());
        w.add("DIRECTION('',(1.,0.,0.))".into());
        let mut groups: Vec<(&str, Vec<Root>)> = vec![];
        for (file, children) in a.files.iter().zip(roots) {
            let key = file.group.as_deref().unwrap_or("").trim();
            if key.len() > 1024 || file.name.len() > 1024 {
                return Err(BAD);
            }
            let node = w.parent(&file.name, &children);
            if let Some((_, list)) = groups.iter_mut().find(|(k, _)| *k == key) {
                list.push(node)
            } else {
                groups.push((key, vec![node]))
            }
        }
        let mut children = vec![];
        for (key, list) in groups {
            if key.is_empty() {
                children.extend(list)
            } else {
                children.push(w.parent(key, &list))
            }
        }
        w.parent(&a.name, &children);
        data = w.data;
    }
    data.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    Ok(data)
}
pub(crate) async fn export(Json(input): Json<Input>) -> Result<Vec<u8>, StatusCode> {
    tokio::task::spawn_blocking(move || write(input).map(String::into_bytes))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
