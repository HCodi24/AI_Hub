use super::*;

pub(super) fn program(mut doc: V, cmd: &V) -> Result<V> {
    fields(cmd, "op name parameters parts sketches groups groupEdit expect", "$")?;
    if let Some(value) = cmd.get("name") {
        let name = display_name(value).context("Invalid $.name")?;
        if list(&doc["parts"])?.is_empty() {
            doc["name"] = V::String(name);
        }
    }
    let mut b = Bindings::default();
    for vars in [&doc["parameters"], &cmd["parameters"]] {
        if vars.is_null() {
            continue;
        }
        for (k, n) in vars.as_object().context("Invalid parameters")? {
            ensure!(
                k != "i"
                    && k.len() <= 32
                    && k.starts_with(|c: char| c.is_ascii_alphabetic())
                    && k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                    && n.as_f64().is_some_and(|x| x.abs() <= 1e7),
                "Invalid parameter"
            );
            b.vars.insert(k.clone(), n.clone());
        }
    }
    ensure!(b.vars.len() <= 64, "Too many parameters");
    for binding in list(&doc["bindings"])? {
        b.old.insert(
            (
                binding["id"].as_str().context("id")?.into(),
                binding["field"].as_str().context("field")?.into(),
            ),
            binding.clone(),
        );
    }
    let mut refs = HashMap::new();
    for kind in ["sketches", "parts"] {
        let sketch = kind == "sketches";
        if doc[kind].is_null() {
            doc[kind] = json!([])
        }
        // A rod part writes sketches of its own, after the command's sketches are in.
        let mut sketches = match doc["sketches"].as_array_mut() {
            Some(list) if !sketch => std::mem::take(list),
            _ => Vec::new(),
        };
        let items = doc[kind].as_array_mut().context("Invalid project")?;
        for item in items.iter_mut() {
            let id = item["id"].as_str().context("Missing id")?.to_owned();
            b.resolve(item, &id, "", 0, true)?;
        }
        ensure!(list(&cmd[kind])?.len() <= 100, "Too many operations");
        for (pos, raw) in list(&cmd[kind])?.iter().enumerate() {
            fields(
                raw,
                if sketch {
                    "key id name plane strokes constraints"
                } else if raw.get("op").is_some() {
                    primitives::allowed(raw)?
                } else {
                    "id name folder group color xyz yaw shape features append repeat rod"
                },
                &format!("$.{kind}[{pos}]"),
            )?;
            if let Some(rod) = raw.get("rod") {
                labeled_fields(rod, "from to radius radius2 name", &format!("$.parts[{pos}].rod"))?;
            }
            let prior = if raw.get("id").is_some() {
                Some(
                    items
                        .iter()
                        .position(|p| p["id"] == raw["id"])
                        .context("Unknown project ID")?,
                )
            } else {
                None
            };
            let repeat = raw
                .get("repeat")
                .map_or(Some(1), V::as_u64)
                .context("Invalid repeat")? as usize;
            ensure!(
                (1..=100).contains(&repeat)
                    && if prior.is_some() {
                        repeat == 1
                    } else {
                        items.len() + repeat <= 100
                    },
                "Invalid repeat or project limit"
            );
            for i in 0..repeat {
                let mut data = raw.clone();
                let map = data.as_object_mut().unwrap();
                map.remove("repeat");
                map.remove("id");
                map.remove("key");
                if !sketch && raw.get("op").is_some() {
                    primitives::build(&mut b, &mut data, &mut sketches, i)?;
                }
                let mut item = if let Some(pos) = prior {
                    items[pos].clone()
                } else if sketch {
                    json!({"id":Uuid::new_v4(),"name":format!("Sketch {}",items.len()+1),"plane":{"label":"XY","origin":[0,0,0],"normal":[0,0,1]}})
                } else {
                    json!({"id":Uuid::new_v4(),"shape":null,"folder":"","color":"#7796aa","xyz":[0,0,0],"yaw":0})
                };
                let id = item["id"].as_str().context("id")?.to_owned();
                if let Some(key) = raw.get("key") {
                    let key = key.as_str().context("Invalid sketch key")?;
                    ensure!(
                        !key.is_empty()
                            && !items.iter().any(|x| x["id"] == key)
                            && refs.insert(key, id.clone()).is_none(),
                        "Duplicate sketch key"
                    );
                }
                if let Some(strokes) = data.get_mut("strokes") {
                    let strokes = strokes.as_array_mut().context("Invalid strokes")?;
                    ensure!(strokes.len() <= 1000, "Too many strokes");
                    compact::expand(strokes, &b.vars, !list(&raw["constraints"])?.is_empty() || !list(&item["constraints"])?.is_empty())?;
                    for s in strokes {
                        let mut d = json!({"construction":false,"sides":6,"width":1,"sweep":90});
                        merge(&mut d, s)?;
                        *s = d;
                    }
                }
                if !sketch && data.get("rod").is_some() {
                    let base = raw["name"].as_str().or(item["name"].as_str());
                    let mut title: String = base.unwrap_or("Thanh").chars().take(60).collect();
                    if repeat > 1 {
                        title = format!("{title} {}", i + 1);
                    }
                    rod(&mut b, &mut data, items, prior, &mut sketches, i, &title)?;
                }
                if item["mount"]["fixed"] == true {
                    ensure!(
                        data.get("xyz").is_none() && data.get("yaw").is_none(),
                        "Fixed part"
                    )
                }
                if item["shape"].is_object() && data["shape"].is_object() {
                    merge(&mut item["shape"], &data["shape"])?;
                    data["shape"] = item["shape"].clone();
                }
                if data.get("features").is_some() || data.get("append").is_some() {
                    for f in list(&data["features"])?.iter().chain(list(&data["append"])?) {
                        ensure!(f.get("suppressed").is_none() && f.get("edgeBase").is_none(),
                            "Only the geometry backend may recover or suppress a finish");
                        if let Some(optional)=f.get("optional") {
                            ensure!(optional.is_boolean() && matches!(f["kind"].as_str(),Some("fillet"|"chamfer"|"cut")),
                                "optional is only valid for cosmetic finishes or grooves");
                        }
                    }
                    let mut fs = list(data.get("features").unwrap_or(&item["features"]))?.to_vec();
                    fs.extend_from_slice(list(&data["append"])?);
                    ensure!(fs.len() <= 32, "Too many features");
                    for (index,f) in fs.iter_mut().enumerate() {
                        ensure!(f.is_object(), "Invalid feature");
                        if matches!(f["kind"].as_str(),Some("fillet"|"chamfer")) && f.get("optional").is_none() {
                            f["optional"]=json!(false);
                        }
                        if let Some(raw)=f.get("edges").cloned() {
                            let name=data["name"].as_str().or_else(||item["name"].as_str()).unwrap_or("?");
                            let why=||format!("{name} · bước {} ({}) · edges={raw}, vertical={}. Chỉ dùng fillet/chamfer. Chọn một hoặc hai mặt khác trục, hoặc nhóm riêng như [\"xmin+ymax|xmax+ymax\"]. Không kết hợp vertical=true.",index+1,f["kind"],f["vertical"]);
                            let edges=normalize_edges(&raw).with_context(why)?;
                            f["edges"]=edges;
                        }
                        if f["axis"].is_null() {
                            f["axis"] = json!(0)
                        }
                        if f["count"].is_null() {
                            f["count"] = json!(2)
                        }
                        if f["value"].is_null() {
                            if f["kind"] == "cut" && f["support"] == "through" {
                                f["value"] = json!(-1)
                            } else if matches!(
                                f["kind"].as_str(),
                                Some("mirror" | "symmetry" | "loft" | "sweep" | "curvedrod" | "curvedcut")
                            ) {
                                f["value"] = json!(0)
                            }
                        }
                        for k in ["sketch", "second"] {
                            if let Some(uid) = f[k].as_str().and_then(|x| refs.get(x)) {
                                f[k] = json!(uid)
                            }
                        }
                    }
                    data["features"] = V::Array(fs);
                    data.as_object_mut().unwrap().remove("append");
                }
                if repeat > 1 {
                    data["name"] = json!(format!(
                        "{} {}",
                        raw["name"].as_str().unwrap_or("Part"),
                        i + 1
                    ))
                }
                b.next.retain(|x| {
                    if x["id"] != id {
                        return true;
                    }
                    let mut keys = x["field"].as_str().unwrap_or("").split('.');
                    let root = keys.next().unwrap_or("");
                    if root == "shape" && raw["shape"].is_object() {
                        return raw["shape"].get(keys.next().unwrap_or("")).is_none();
                    }
                    raw.get(root).is_none()
                });
                if data.get("name").is_some() || item.get("name").is_none() {
                    let name = display_name(&data["name"]).or_else(|| display_name(&item["name"]))
                        .unwrap_or_else(|| format!("Part {}", items.len()+1));
                    data["name"] = json!(name);
                }
                b.resolve(&mut data, &id, "", i, false)?;
                if let Some(fs)=data["features"].as_array() {
                    for (k,f) in fs.iter().enumerate() {
                        if f["kind"]=="cut" && f["optional"]==true {
                            ensure!(k+1==fs.len() && (f["support"].is_null() || f["support"]=="fixed")
                                && f["value"].as_f64().is_some_and(|v| (0.001..=1.).contains(&v.abs())),
                                "Optional groove must be the last fixed cut, at most 1 mm deep");
                        }
                    }
                }
                b.touched.insert(id);
                // A plane sent by the AI replaces the whole default, and the document needs its display name.
                if sketch {
                    if let Some(plane) = data.get_mut("plane").and_then(V::as_object_mut) {
                        plane.entry("label").or_insert_with(|| {
                            prior.map_or_else(|| json!("Mặt phẳng"), |_| item["plane"]["label"].clone())
                        });
                    }
                }
                merge(&mut item, &data)?;
                if let Some(pos) = prior {
                    items[pos] = item
                } else {
                    items.push(item)
                }
            }
        }
        if !sketch {
            doc["sketches"] = V::Array(sketches);
        }
    }
    for sketch in doc["sketches"].as_array_mut().into_iter().flatten() {
        unit_normal(&mut sketch["plane"]["normal"])?;
    }
    doc["parameters"] = V::Object(b.vars);
    doc["bindings"] = V::Array(b.next);
    let previous_groups = doc["groups"].clone();
    if let Some(edit) = cmd.get("groupEdit") {
        ensure!(cmd.get("groups").is_none(), "Use groups or groupEdit separately");
        fields(edit, "id xyz rotation angle", "$.groupEdit")?;
        let id = edit["id"].as_str().context("Missing group id")?;
        let group = doc["groups"].as_array_mut().context("Missing groups")?
            .iter_mut().find(|g| g["id"] == id).context("Unknown group id")?;
        for key in ["xyz", "rotation"] {
            if let Some(value) = edit.get(key) {
                group[key] = value.clone();
            }
        }
        if let Some(angle) = edit.get("angle") {
            ensure!(group["hinge"].is_object(), "Group has no hinge");
            group["hinge"]["angle"] = angle.clone();
        }
    }
    if let Some(groups) = cmd.get("groups") {
        doc["groups"] = groups.clone();
    }
    crate::api::cad::mates::groups::resolve(&mut doc, &mut b.touched)?;
    let parts = list(&doc["parts"])?;
    // Changing a joint limit or replacing a constant with an expression can leave the pose unchanged.
    if previous_groups != doc["groups"] {
        let groups = list(&doc["groups"])?;
        let old = list(&previous_groups)?;
        for p in parts {
            let mut id = &p["group"];
            while let Some(g) = groups.iter().find(|g| g["id"] == *id) {
                if !old.contains(g) {
                    b.touched.insert(p["id"].as_str().context("Missing part id")?.into());
                    break;
                }
                id = &g["parent"];
            }
        }
    }
    let expected = &cmd["expect"];
    if !expected.is_null() {
        labeled_fields(expected, "size count part name source", "$.expect")?;
        if let Some(source)=expected.get("source") {
            ensure!(matches!(source.as_str(),Some("user"|"measured"|"photo"|"assumed")) && expected["size"].is_array(),"Invalid dimension source");
        }
    }
    if let Some(count) = expected.get("count") {
        ensure!(
            count.as_u64() == Some(parts.len() as u64),
            "Số chi tiết đếm được {}, AI dự tính {count}",
            parts.len()
        )
    }
    if let Some(size) = expected.get("size") {
        ensure!(
            list(size)?.len() == 3
                && list(size)?
                    .iter()
                    .all(|x| x.as_f64().is_some_and(|v| v > 0.0)),
            "Invalid expected size"
        )
    }
    // New parts have no UUID in the prompt. Resolve a 1-based final position once.
    let expected_part = if let Some(target) = expected.get("part") {
        ensure!(expected.get("size").is_some(), "Missing expected size");
        let part = if let Some(n) = target.as_u64() {
            n.checked_sub(1).and_then(|i| parts.get(i as usize))
        } else {
            parts.iter().find(|p| target.is_string() && p["id"] == *target)
        }.context("Unknown measurement target")?;
        Some(&part["id"])
    } else {
        None
    };
    for p in parts {
        let mut copies = 1u64;
        for (index,f) in list(&p["features"])?.iter().enumerate() {
            if let Some(grow) = f.get("grow") {
                ensure!(f["kind"] == "cut" && grow.as_f64().is_some_and(|g| g > 0. && g <= 2.),
                    "INVALID_GROW: cut only, 0 < grow <= 2 mm");
            }
            if let Some(edges)=f.get("edges") {
                let feature: mutis_cad::features::Feature = serde_json::from_value(f.clone())?;
                ensure!(feature.edge_masks().is_some_and(|m| !m.is_empty()),
                    "{} · bước {} ({}) · edges={edges}, vertical={}. Chỉ dùng fillet/chamfer với vertical=false. Chọn hai mặt khác trục hoặc tách nhóm như [\"xmin+ymax|xmax+ymax\"].",
                    p["name"],index+1,f["kind"],f["vertical"]);
            }
            if f["kind"] == "curvedrod" || f.get("points").is_some() {
                // A curved cut cannot start a part, so its points are checked as a rod.
                let mut probe = f.clone();
                if probe["kind"] == "curvedcut" {
                    probe["kind"] = json!("curvedrod");
                }
                let feature = serde_json::from_value(probe)?;
                ensure!(
                    mutis_cad::features::program(None, Default::default(), &[feature]).is_some(),
                    "Invalid curvedrod points"
                );
            }
            if f["kind"] == "pattern" {
                let n = f["count"].as_u64().context("Invalid count")?;
                ensure!(
                    (2..=64).contains(&n) && copies * n <= 1000,
                    "Too many copies"
                );
                copies *= n;
            }
            for key in ["sketch", "second"] {
                if let Some(r) = f.get(key) {
                    ensure!(
                        list(&doc["sketches"])?.iter().any(|s| s["id"] == *r),
                        "Unknown sketch"
                    );
                    if b.touched.contains(r.as_str().context("Invalid reference")?) {
                        b.touched.insert(p["id"].as_str().unwrap().into());
                    }
                }
            }
        }
    }
    let changed = parts
        .iter()
        .filter(|p| b.touched.contains(p["id"].as_str().unwrap_or("")))
        .collect::<Vec<_>>();
    let focus = changed.first().context("No affected part")?["id"].clone();
    let changed=changed.len();
    let target=expected_part.cloned().unwrap_or_default();
    let estimate=matches!(expected["source"].as_str(),Some("photo"|"assumed"));
    if expected.get("source").is_some() {
        let prior=&doc["dimensionTarget"];
        ensure!(!estimate || !matches!(prior["source"].as_str(),Some("user"|"measured")),
            "Cannot downgrade a confirmed dimension to an estimate");
        doc["dimensionTarget"]=json!({"size":expected["size"],"part":target,"source":expected["source"]});
    }
    let hard=&doc["dimensionTarget"];
    let confirmed=matches!(hard["source"].as_str(),Some("user"|"measured"));
    let (size,part)=if confirmed {(&hard["size"],&hard["part"])} else if estimate {(&V::Null,&V::Null)} else {(&expected["size"],&target)};
    Ok(json!({"doc":doc,"focus":focus,"expected":size,"expectedPart":part,"changed":changed}))
}
