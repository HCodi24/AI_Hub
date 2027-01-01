use super::{CliCommand, Locate, USAGE_TEXT};

pub(in crate::features::desktop) fn parse_args(args: &[String]) -> Result<CliCommand, String> {
    let Some((first, rest)) = args.split_first() else {
        return Err(format!("Thiếu lệnh con cho 'desktop'.\n{USAGE_TEXT}"));
    };

    match first.as_str() {
        "help" | "--help" | "-h" => Ok(CliCommand::Help),
        "grant" | "revoke" | "resume" => Err(
            "CLI không hỗ trợ lệnh grant/revoke/resume; chỉ người dùng mới được cấp hoặc thu hồi quyền từ giao diện ứng dụng."
                .into(),
        ),
        "status" => {
            ensure_no_extra_args("status", rest)?;
            Ok(CliCommand::Status)
        }
        "windows" => {
            ensure_no_extra_args("windows", rest)?;
            Ok(CliCommand::Windows)
        }
        "stop" => {
            ensure_no_extra_args("stop", rest)?;
            Ok(CliCommand::Stop)
        }
        "snapshot" => parse_snapshot_args(rest),
        "open" => match rest {
            [app] if !app.starts_with('-') => Ok(CliCommand::Open { app: app.clone() }),
            _ => Err("Cú pháp: ai-hub desktop open APP (tên tiến trình, ví dụ notepad, chrome, msedge)".into()),
        },
        "preview" => parse_preview_args(rest),
        "click" => parse_click_args(rest),
        "type" => parse_type_args(rest),
        "press" => parse_press_args(rest),
        "scroll" => parse_scroll_args(rest),
        unknown => Err(format!("Lệnh con desktop không hợp lệ: '{unknown}'.\n{USAGE_TEXT}")),
    }
}

fn ensure_no_extra_args(cmd: &str, rest: &[String]) -> Result<(), String> {
    if let Some(extra) = rest.first() {
        return Err(format!("Lệnh '{cmd}' không nhận tham số '{extra}'."));
    }
    Ok(())
}

pub(super) fn next_value<'a>(
    flag: &str,
    iter: &mut std::slice::Iter<'a, String>,
) -> Result<&'a str, String> {
    iter.next()
        .map(String::as_str)
        .ok_or_else(|| format!("Tùy chọn '{flag}' cần có giá trị đi kèm."))
}

fn parse_snapshot_args(args: &[String]) -> Result<CliCommand, String> {
    let mut app: Option<String> = None;
    let mut window: Option<String> = None;
    let mut find = None;
    let mut role = None;
    let mut wait = None;
    let mut interactive = true;
    let mut max_elements: Option<usize> = None;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--app" => {
                let val = next_value("--app", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--app' không được để trống.".into());
                }
                app = Some(val.to_string());
            }
            "--window" => {
                let val = next_value("--window", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--window' không được để trống.".into());
                }
                window = Some(val.to_string());
            }
            "--find" => find = Some(next_value("--find", &mut iter)?.to_owned()),
            "--role" => role = Some(next_value("--role", &mut iter)?.to_owned()),
            "--wait" => wait = Some(parse_wait(next_value("--wait", &mut iter)?)?),
            "--all" => interactive = false,
            "--max" => {
                let raw = next_value("--max", &mut iter)?;
                let parsed = raw
                    .parse::<usize>()
                    .map_err(|_| format!("Giá trị '--max' không hợp lệ: '{raw}'."))?;
                if parsed == 0 {
                    return Err("Giá trị '--max' phải lớn hơn 0.".into());
                }
                max_elements = Some(parsed);
            }
            unknown => return Err(format!("Tham số không hợp lệ cho 'snapshot': '{unknown}'.")),
        }
    }

    if app.is_some() && window.is_some() {
        return Err("Chỉ dùng một trong hai tùy chọn '--app' hoặc '--window'.".into());
    }
    if wait.is_some() && find.is_none() && role.is_none() {
        return Err("'--wait' chỉ dùng kèm '--find' hoặc '--role'.".into());
    }

    Ok(CliCommand::Snapshot {
        app,
        window,
        interactive,
        find,
        role,
        wait,
        max_elements,
    })
}

pub(super) fn parse_wait(raw: &str) -> Result<u64, String> {
    raw.trim()
        .parse::<u64>()
        .ok()
        .filter(|seconds| (1..=15).contains(seconds))
        .ok_or_else(|| "'--wait' phải là số giây từ 1 đến 15.".into())
}

fn parse_click_args(args: &[String]) -> Result<CliCommand, String> {
    let mut ref_id: Option<String> = None;
    let mut snapshot: Option<String> = None;
    let mut x: Option<i32> = None;
    let mut y: Option<i32> = None;
    let mut button: Option<String> = None;
    let mut double = false;
    let mut locate = Locate::default();

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if locate.take(arg, &mut iter)? {
            continue;
        }
        match arg.as_str() {
            "--snapshot" => {
                let val = next_value("--snapshot", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--snapshot' không được để trống.".into());
                }
                snapshot = Some(val.to_string());
            }
            "--ref" => {
                let val = next_value("--ref", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--ref' không được để trống.".into());
                }
                if ref_id.is_some() {
                    return Err("Chỉ truyền một tham chiếu phần tử cho 'click'.".into());
                }
                ref_id = Some(val.to_string());
            }
            "--x" => {
                let raw = next_value("--x", &mut iter)?;
                x = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Tọa độ '--x' không hợp lệ: '{raw}'."))?,
                );
            }
            "--y" => {
                let raw = next_value("--y", &mut iter)?;
                y = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Tọa độ '--y' không hợp lệ: '{raw}'."))?,
                );
            }
            "--button" => {
                let raw = next_value("--button", &mut iter)?.trim().to_ascii_lowercase();
                if !matches!(raw.as_str(), "left" | "right" | "middle") {
                    return Err(format!(
                        "Giá trị '--button' không hợp lệ: '{raw}' (chỉ hỗ trợ left, right, middle)."
                    ));
                }
                button = Some(raw);
            }
            "--double" => double = true,
            flag if flag.starts_with('-') => {
                return Err(format!("Tùy chọn không hợp lệ cho 'click': '{flag}'."));
            }
            positional => {
                if ref_id.is_some() {
                    return Err(format!("Tham số dư thừa cho 'click': '{positional}'."));
                }
                let val = positional.trim();
                if val.is_empty() {
                    return Err("Tham chiếu phần tử cho 'click' không được để trống.".into());
                }
                ref_id = Some(val.to_string());
            }
        }
    }

    let has_ref = ref_id.is_some() || snapshot.is_some();
    let has_point = x.is_some() || y.is_some();

    if let Some(locate) = locate.into_option(has_ref || has_point)? {
        if has_ref || has_point {
            return Err("Lệnh 'click' chỉ chọn một cách: '--find' hoặc '<REF> --snapshot ID'.".into());
        }
        return Ok(CliCommand::ClickFind { locate, button, double });
    }
    if has_ref && has_point {
        return Err("Không thể kết hợp tham chiếu (--snapshot/<REF>) với tọa độ (--x/--y).".into());
    }
    if has_ref {
        let (Some(snapshot), Some(ref_id)) = (snapshot, ref_id) else {
            return Err("Lệnh 'click' theo phần tử cần đồng thời <REF> và '--snapshot ID'.".into());
        };
        return Ok(CliCommand::ClickRef {
            snapshot,
            ref_id,
            button,
            double,
        });
    }
    if has_point {
        let (Some(x), Some(y)) = (x, y) else {
            return Err("Lệnh 'click' theo tọa độ cần đồng thời '--x N' và '--y N'.".into());
        };
        return Ok(CliCommand::ClickPoint {
            x,
            y,
            button,
            double,
        });
    }

    Err("Lệnh 'click' cần '--find TEXT', '<REF> --snapshot ID' hoặc '--x N --y N'.".into())
}

fn parse_type_args(args: &[String]) -> Result<CliCommand, String> {
    let (text, snapshot, ref_id, locate) = parse_value_and_target("type", args)?;
    Ok(CliCommand::Type {
        text,
        snapshot,
        ref_id,
        locate,
    })
}

/// One positional value plus an optional `--ref REF --snapshot ID` target (or `--find` for `type`), shared by `type` and `press`.
#[allow(clippy::type_complexity)]
fn parse_value_and_target(
    name: &str,
    args: &[String],
) -> Result<(String, Option<String>, Option<String>, Option<Locate>), String> {
    let mut text: Option<String> = None;
    let mut ref_id: Option<String> = None;
    let mut snapshot: Option<String> = None;
    let mut locate = Locate::default();
    let mut after_double_dash = false;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if !after_double_dash {
            if name == "type" && locate.take(arg, &mut iter)? {
                continue;
            }
            match arg.as_str() {
                "--" => {
                    after_double_dash = true;
                    continue;
                }
                "--ref" => {
                    let val = next_value("--ref", &mut iter)?.trim();
                    if val.is_empty() {
                        return Err("Giá trị '--ref' không được để trống.".into());
                    }
                    ref_id = Some(val.to_string());
                    continue;
                }
                "--snapshot" => {
                    let val = next_value("--snapshot", &mut iter)?.trim();
                    if val.is_empty() {
                        return Err("Giá trị '--snapshot' không được để trống.".into());
                    }
                    snapshot = Some(val.to_string());
                    continue;
                }
                flag if flag.starts_with('-') => {
                    return Err(format!("Tùy chọn không hợp lệ cho '{name}': '{flag}'."));
                }
                _ => {}
            }
        }

        if text.is_some() {
            return Err(format!("Tham số dư thừa cho '{name}': '{arg}'."));
        }
        text = Some(arg.clone());
    }

    let Some(text) = text else {
        return Err(match name {
            "press" => "Lệnh 'press' cần tên phím (ví dụ: Enter, Ctrl+A).".into(),
            _ => "Lệnh 'type' cần chuỗi văn bản cần nhập.".into(),
        });
    };
    if ref_id.is_some() != snapshot.is_some() {
        return Err(format!("Lệnh '{name}' cần truyền đồng thời cả '--ref' và '--snapshot'."));
    }
    let locate = locate.into_option(ref_id.is_some())?;
    if locate.is_some() && ref_id.is_some() {
        return Err(format!("Lệnh '{name}' chỉ chọn một cách: '--find' hoặc '--ref'/'--snapshot'."));
    }
    Ok((text, snapshot, ref_id, locate))
}

fn parse_preview_args(args: &[String]) -> Result<CliCommand, String> {
    const USAGE: &str = "Cú pháp: ai-hub desktop preview --app NAME | --screen [--seconds 1-30]";
    let (mut app, mut screen, mut seconds) = (None, false, None);
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--screen" if !screen => screen = true,
            "--app" if app.is_none() => {
                app = Some(next_value("--app", &mut iter)?.trim().to_owned()).filter(|a| !a.is_empty());
                if app.is_none() {
                    return Err(USAGE.into());
                }
            }
            "--seconds" if seconds.is_none() => {
                let value = next_value("--seconds", &mut iter)?;
                seconds = Some(value.trim().parse::<u64>().ok().filter(|s| (1..=30).contains(s))
                    .ok_or("'--seconds' phải là số từ 1 đến 30.")?);
            }
            _ => return Err(USAGE.into()),
        }
    }
    match (app, screen) {
        (Some(app), false) => Ok(CliCommand::Preview { app, seconds }),
        (None, true) => Ok(CliCommand::PreviewScreen { seconds }),
        _ => Err(USAGE.into()),
    }
}

fn parse_press_args(args: &[String]) -> Result<CliCommand, String> {
    let (key, snapshot, ref_id, _) = parse_value_and_target("press", args)?;
    let key = key.trim();
    if key.is_empty() {
        return Err("Tên phím cho 'press' không được để trống.".into());
    }
    Ok(CliCommand::Press {
        key: key.to_string(),
        snapshot,
        ref_id,
    })
}

fn parse_scroll_args(args: &[String]) -> Result<CliCommand, String> {
    let mut dx: Option<i32> = None;
    let mut dy: Option<i32> = None;
    let mut ref_id: Option<String> = None;
    let mut snapshot: Option<String> = None;
    let mut locate = Locate::default();

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if locate.take(arg, &mut iter)? {
            continue;
        }
        match arg.as_str() {
            "--dx" => {
                let raw = next_value("--dx", &mut iter)?;
                dx = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Giá trị '--dx' không hợp lệ: '{raw}'."))?,
                );
            }
            "--dy" => {
                let raw = next_value("--dy", &mut iter)?;
                dy = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Giá trị '--dy' không hợp lệ: '{raw}'."))?,
                );
            }
            "--ref" => {
                let val = next_value("--ref", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--ref' không được để trống.".into());
                }
                ref_id = Some(val.to_string());
            }
            "--snapshot" => {
                let val = next_value("--snapshot", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--snapshot' không được để trống.".into());
                }
                snapshot = Some(val.to_string());
            }
            unknown => return Err(format!("Tham số không hợp lệ cho 'scroll': '{unknown}'.")),
        }
    }

    if ref_id.is_some() != snapshot.is_some() {
        return Err("Lệnh 'scroll' cần truyền đồng thời cả '--ref' và '--snapshot'.".into());
    }
    let locate = locate.into_option(ref_id.is_some())?;
    if locate.is_some() == ref_id.is_some() {
        return Err("Lệnh 'scroll' cần đúng một cách chọn phần tử: '--find' hoặc '--ref'/'--snapshot'.".into());
    }

    Ok(CliCommand::Scroll {
        dx,
        dy,
        snapshot,
        ref_id,
        locate,
    })
}
