use super::*;

pub(in super::super) async fn check(input: &Input, suggest: bool) -> Result<Value, StatusCode> {
    let parts = &input.parts;
    let n = parts.len();
    let mut ids = HashSet::new();
    if n == 0
        || n > 100
        || input.sketches.len() > 100
        || parts.iter().any(|p| {
            p["id"]
                .as_str()
                .is_none_or(|id| id.is_empty() || !ids.insert(id))
                || list(&p["features"]).len() > 32
        })
    {
        return Err(BAD);
    }
    if n == 1 && parts[0]["mount"]["parent"].is_null() && parts[0]["fits"].is_null() {
        return Ok(json!({"issues":[],"corrections":[]}));
    }
    let requests = (0..n)
        .map(|i| serde_json::from_value(input.request(i).map_err(|_| BAD)?).map_err(|_| BAD))
        .collect::<Result<Vec<_>, _>>()?;
    let mut pairs = vec![];
    let mut embedded = vec![false; n * n];
    let mut invalid = vec![None; n];
    let mut details = vec![Vec::new(); n];
    let mut indices = vec![];
    for (i, p) in parts.iter().enumerate() {
        if !p["fits"].is_null() && (!p["fits"].is_array() || list(&p["fits"]).len() > 16) {
            return Err(BAD);
        }
        for (index, f) in list(&p["fits"]).iter().enumerate() {
            if let Some(j) = parts
                .iter()
                .position(|q| q["id"] == f["host"])
                .filter(|&j| j != i)
            {
                if let Some(pair) = fit_request(input, i, j, f) {
                    if f["kind"] == "embed" {
                        embedded[i * n + j] = true;
                        embedded[j * n + i] = true;
                    }
                    indices.push(index);
                    pairs.push(pair)
                } else {
                    details[i].push(json!({"index":index,"reason":"REFERENCE"}));
                    invalid[i] = Some("INVALID_FIT")
                }
            } else {
                details[i].push(json!({"index":index,"reason":"REFERENCE"}));
                invalid[i] = Some("INVALID_FIT")
            }
        }
    }
    let (bounds, links, results, volumes) = native_step::contacts(requests, pairs.clone()).await?;
    let mut seated = vec![false; n * n];
    for ((pair, result), index) in pairs.iter().zip(results).zip(indices) {
        let (i, j) = (pair[0] as usize, pair[1] as usize);
        if result.status != 1 {
            let reason = match result.reason {
                1 => "DEPTH",
                2 => "CONTACT",
                3 => "COVERAGE",
                4 => "BLOCKED",
                5 => "NO_ENTRY",
                6 => "CLEARANCE",
                7 => "HINGE_AXIS",
                _ if result.status == 0 => "UNMEASURED",
                _ => "GEOMETRY",
            };
            let mut detail = json!({"index":index,"reason":reason,"gapMm":result.gap,
                "engagementMm":result.measured_depth,"requiredDepthMm":pair[4],
                "requiredClearanceMm":pair[5],"coverage":result.covered_fraction});
            if result.reason==3 {
                detail["missingAreaMm2"]=json!(result.missing_area);
                detail["missingCenterMm"]=json!(result.missing_center);
                detail["missingRegionCount"]=json!(result.region_count);
                detail["missingRegions"]=json!(result.regions.iter().take(result.region_count as usize)
                    .enumerate().map(|(k,xyz)|json!({
                        "edge":result.edge_mask & (1u32<<k)!=0,
                        "corners":xyz.chunks_exact(3).collect::<Vec<_>>()
                    })).collect::<Vec<_>>());
            }
            if pair[3]>=6. && result.reason==6 && result.forward.status==2 {
                detail["travelMm"]=json!(result.forward.angle);
            }
            if result.pin_radius > 0. && result.status == 2 && result.reason == 0 {
                detail = json!({"index":index,"reason":"PIN","pinDiameterMm":2.*result.pin_radius,
                    "boreDiameterMm":2.*result.bore_radius,"offsetMm":result.offset,"delta":[result.dx,result.dy],
                    "clearanceMm":result.bore_radius-result.pin_radius-result.offset,
                    "engagementMm":result.engagement,"requiredClearanceMm":pair[5],"requiredDepthMm":pair[4]});
            }
            if result.forward.obstacle > 0 && result.forward.status == 2 {
                detail["reason"] = json!(if pair[3]>=6. {"SLIDE"} else {"TRAVEL"});
                detail["movingFace"]=json!(result.forward.moving_face);
                detail["obstacleFace"]=json!(result.forward.obstacle_face);
                detail["axialShift"]=json!(result.forward.axial_shift);
                if pair[3]>=6. {detail["travelMm"]=json!(result.forward.angle)}
                else {
                    detail["angle"] = json!(result.forward.angle);
                    let steps: Vec<u32> = (0..32)
                        .filter(|b| result.forward.moving_step_mask & (1u32 << b) != 0)
                        .map(|b| b + 1)
                        .collect();
                    if !steps.is_empty() {
                        detail["movingSteps"] = json!(steps);
                    }
                    if result.forward.endpoint_volume > 1e-6 {
                        detail["endpointVolumeMm3"] = json!(result.forward.endpoint_volume);
                    }
                }
                detail["obstacle"] = parts[result.forward.obstacle as usize - 1]["id"].clone();
                detail["pointMm"] = json!(result.forward.point);
                detail["volumeMm3"] = json!(result.forward.volume);
                detail["reverseClear"] = json!(result.reverse.status == 1);
                if result.reverse.status == 2 {
                    detail["reverseShift"]=json!(result.reverse.axial_shift);
                    detail["reverseMovingFace"]=json!(result.reverse.moving_face);
                    detail["reverseObstacleFace"]=json!(result.reverse.obstacle_face);
                    detail["reverseObstacle"] =
                        parts[result.reverse.obstacle as usize - 1]["id"].clone();
                    detail["reverseAngle"] = json!(result.reverse.angle);
                    detail["reverseVolumeMm3"] = json!(result.reverse.volume);
                    detail["reversePointMm"] = json!(result.reverse.point);
                }
            }
            detail["host"] = parts[j]["id"].clone();
            if pair[2] > 0. {
                detail["feature"] = json!(pair[2] as usize);
            }
            if matches!(detail["reason"].as_str(),Some("TRAVEL"|"HINGE_AXIS")) {
                if let Some(first)=details[i].iter_mut().find(|d|d["reason"]==detail["reason"]){
                    first["hingeIndices"].as_array_mut().ok_or(BAD)?.push(json!(index));
                } else {
                    detail["hingeIndices"]=json!([index]);
                    details[i].push(detail);
                }
            } else { details[i].push(detail); }
        }
        match result.status {
            1 if links[i * n + j] != 2 || embedded[i * n + j] => {
                seated[i * n + j] = true;
                seated[j * n + i] = true;
            }
            0 if invalid[i].is_none() => invalid[i] = Some("UNVERIFIED_FIT"),
            0 => {}
            _ => invalid[i] = Some("INVALID_FIT"),
        }
    }
    let touches = |i: usize, j: usize| links[i * n + j] != 0 || seated[i * n + j];
    let main = (0..n)
        .max_by(|&i, &j| area(&bounds[i]).total_cmp(&area(&bounds[j])))
        .ok_or(BAD)?;
    let mut connected = vec![false; n];
    connected[main] = true;
    let mut todo = vec![main];
    while let Some(i) = todo.pop() {
        for j in 0..n {
            if !connected[j] && touches(i, j) {
                connected[j] = true;
                todo.push(j)
            }
        }
    }
    let mut issues = vec![];
    let mut corrections: Vec<Value> = vec![];
    let pipes: Vec<_> = (0..n).filter(|&j| pipe(&parts[j])).collect();
    let mut reserved = std::collections::HashMap::new();
    for (i, p) in parts.iter().enumerate() {
        let b = &bounds[i];
        let parent = parts.iter().position(|q| q["id"] == p["mount"]["parent"]);
        let broken = parent.is_some_and(|j| !touches(i, j));
        let seat =
            (i != main && (pipe(p) || filter(p)) && touches(i, main) && upright(input, i, b))
                .then(|| drain_offset(input, main, b))
                .flatten();
        let is_filter = filter(p) && !pipes.is_empty() && seat.is_none();
        let wrong = is_filter
            && !parent.is_some_and(|j| {
                pipes.contains(&j)
                    && touches(i, j)
                    && coaxial(b, &bounds[j])
                    && p["mount"]["kind"] == "concentric"
            });
        // OCCT reports 1 for contact and 2 for positive common volume.
        // Report each pair on the smaller component, even when it is mounted.
        // Only an explicit embed may share volume with its declared host.
        let overlaps = |j: usize| links[i * n + j] == 2 && !embedded[i * n + j];
        let collision = (0..n).any(|j| {
            overlaps(j) && (area(b) < area(&bounds[j]) || (area(b) == area(&bounds[j]) && i < j))
        });
        let off_axis = seat.is_some_and(|d| d > EPS);
        if connected[i] && !broken && !wrong && !collision && !off_axis && invalid[i].is_none() {
            continue;
        }
        let outside =
            (0..3).any(|k| b[k] < bounds[main][k] - EPS || b[k + 3] > bounds[main][k + 3] + EPS);
        let locked = p["mount"]["fixed"] == true
            || p.get("profileLocks").is_some()
            || input.bound(&p["id"])
            || parts.iter().any(|q| q["mount"]["parent"] == p["id"]);
        if suggest
            && !locked
            && !collision
            && !details[i].is_empty()
            && details[i]
                .iter()
                .all(|d| d["reason"] == "TRAVEL" && d["reverseClear"] == true)
            && !list(&p["fits"])
                .iter()
                .any(|f| f["kind"] == "slot" || f["kind"] == "latch")
        {
            corrections.push(json!({"partId":p["id"],"reverseHinges":true}));
        }
        #[cfg(feature = "native-step")]
        if suggest
            && (invalid[i].is_none() || details[i].iter().all(|d|d["reason"]=="CONTACT"))
            && i != main
            && !locked
            && !collision
            && !connected[i]
            && (names(p, &["door", "cửa", "panel", "nắp", "lid", "cover"]) ||
                list(&p["fits"]).iter().any(|f|f["kind"]=="opening" && f["host"]==parts[main]["id"]))
            && (p["mount"].is_null()
                || (parent == Some(main)
                    && broken
                    && matches!(
                        p["mount"]["kind"].as_str(),
                        Some("plane" | "angle" | "distance")
                    )
                    && (p["mount"]["kind"] != "distance"
                        || p["mount"]["value"].as_f64() == Some(0.))))
        {
            if let Some(fix) = panel_mount(input, main, i).await {
                corrections.push(fix);
            }
        }
        let mut seats = vec![];
        if is_filter && !locked && upright(input, i, b) {
            for &j in &pipes {
                let t = &bounds[j];
                if !connected[j] || !upright(input, j, t) || (span(t, 0) - span(b, 0)).abs() > EPS {
                    continue;
                }
                for (side, z) in [(0, t[2] - b[5]), (1, t[5] - b[2])] {
                    if z.abs() > EPS {
                        continue;
                    }
                    if parts.iter().enumerate().any(|(k, q)| {
                        k != i
                            && filter(q)
                            && touches(k, j)
                            && coaxial(&bounds[k], t)
                            && (center(&bounds[k], 2) > center(t, 2)) == (side == 1)
                    }) {
                        continue;
                    }
                    seats.push((j, side, z));
                }
            }
        }
        if suggest
            && seats.len() == 1
            && (!connected[i] || (touches(i, seats[0].0) && coaxial(b, &bounds[seats[0].0])))
            && p["mount"].is_null()
        {
            let (j, side, z) = seats[0];
            let origin = |part: &Value| -> Option<f64> {
                if !part["shape"].is_null() {
                    part["xyz"][2].as_f64()
                } else {
                    Some(
                        input.sketch(&part["features"][0]["sketch"])?["plane"]["origin"][2]
                            .as_f64()?
                            + part["xyz"][2].as_f64()?,
                    )
                }
            };
            let dz = origin(p).ok_or(BAD)? + z - origin(&parts[j]).ok_or(BAD)?;
            let yaw = |p: &Value| {
                if p["shape"].is_null() {
                    0.
                } else {
                    p["yaw"].as_f64().unwrap_or(0.)
                }
            };
            let mount = json!({"kind":"concentric","parent":parts[j]["id"],"offset":[0,0,dz],
                "rotation":[0,0,(yaw(p)-yaw(&parts[j])).to_degrees()],"value":0,"fixed":false});
            reserved
                .entry((j, side))
                .and_modify(|v| *v = None)
                .or_insert(Some(json!({"partId":p["id"],"mount":mount})));
        }
        let code = if collision {
            "SOLID_OVERLAP"
        } else if let Some(reason) = invalid[i] {
            reason
        } else if off_axis {
            "OFF_AXIS"
        } else if wrong {
            "UNSEATED_FILTER"
        } else if broken {
            "INVALID_ATTACHMENT"
        } else if outside {
            "OUTSIDE_ASSEMBLY"
        } else {
            "DETACHED_PART"
        };
        let targets: Vec<_> = (0..n)
            .filter(|&j| {
                j != i
                    && if collision {
                        overlaps(j)
                    } else if off_axis {
                        j == main
                    } else {
                        connected[j] && (!is_filter || pipe(&parts[j]))
                    }
            })
            .map(|j| {
                let mut target = json!({"id":parts[j]["id"],"name":parts[j]["name"],"bounds":bounds[j],
                "xyz":parts[j]["xyz"],"yaw":parts[j]["yaw"],"mount":parts[j]["mount"]});
                if collision {
                    target["volumeMm3"] = json!(volumes[i * n + j]);
                }
                target
            })
            .collect();
        issues.push(json!({"partId":p["id"],"code":code,"fit":details[i].first(),"fitErrors":details[i],"bounds":b,"outside":outside,"locked":locked,"targets":targets}));
    }
    corrections.extend(reserved.into_values().flatten());
    Ok(json!({"issues":issues,"corrections":corrections}))
}
