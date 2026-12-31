use super::*;

fn has_dimension(s: &str) -> bool {
    s.split_whitespace().any(|word| {
        ["mm", "cm"].iter().any(|unit| {
            word.strip_suffix(unit).is_some_and(|n| n.parse::<f64>().is_ok())
        })
    })
}

pub(super) fn intent(text: &str, face: bool) -> &'static str {
    let s = crate::features::addons::cad::normalize(text);
    let has = |terms: &str| {
        terms
            .split('|')
            .any(|term| s.contains(&format!(" {term} ")))
    };
    if text.starts_with('/') || has("soma|solidcraft|code|website|font|css|giao dien|thanh cong cu|toolbar|sidebar|menu|hop thoai|icon|frontend|backend|ma nguon|nut luu|nut xoa|nut hoan tac|nut lam lai|cum nut|ui|ux") {
        return "chat";
    }
    if !face && has("model ai|mo hinh ai|mo hinh ngon ngu|ai model|language model")
        && !has("cad|3d|ban ve|dang ve") {
        return "chat";
    }
    if !face
        && has("ban ve moi|ban ve rieng|ban ve khac|mo hinh moi|mo hinh rieng|mo hinh khac|model moi|model rieng|du an moi|tab moi|ve rieng|ve moi|ve lai tu dau|new drawing|new model|separate model|separate drawing|start from scratch")
        && !has("khong tao|khong can tao|khong muon tao|khong ve|khong mo|dung tao|dung ve|dung mo|do not|don t")
    {
        return "new";
    }
    if text.contains('?') {
        return "context";
    }
    if has("ve them|ve tiep|thiet ke them|lap them|gan them")
        || (has("vua du|vua khit|om sat|thu gon|gon lai")
            && has("hinh tron|phan tron|den|hop|duong kinh|khe ho|chi tiet|mo hinh|ban ve"))
        || (has("thiet ke|ve|them|lap|gan|lam|tao|sua|dung|tich hop|bo sung|phat trien")
            && (face || has("phan nay|phan tron nay|hinh tron nay|chi tiet nay|hien co|dang mo|dang ve|vua ve|co san|bao quanh|xung quanh|model nay|mo hinh nay")))
    {
        return "edit";
    }
    let words = s.trim();
    let words = ["ok ", "oke ", "okay ", "dong y "]
        .iter()
        .find_map(|lead| words.strip_prefix(lead))
        .unwrap_or(words);
    match words.strip_suffix(" di").unwrap_or(words) {
        "bo de xuat" | "huy de xuat" => return "cancel",
        _ => {}
    }
    match words {
        "hoan tac" | "hoan tac cad" | "undo" => return "undo",
        "lam lai cad" | "redo" => return "redo",
        "lam tiep" | "tiep tuc" | "ve tiep" | "sua lai" | "lam lai" => return "edit",
        _ => {}
    }
    if ["", " di", " luon", " de xuat", " ban ve"]
        .iter()
        .any(|suffix| {
            matches!(
                words.strip_suffix(suffix),
                Some(
                    "thuc hien"
                        | "ap dung"
                        | "lam"
                        | "dong y"
                        | "xac nhan"
                        | "ok"
                        | "oke"
                        | "apply"
                        | "go ahead"
                )
            )
        })
    {
        return "confirm";
    }
    if has("duc|khoan|cat|bo|vat|tang|giam|doi|sua|them|bot|xoa|xoay|di chuyen|keo dai|thu nho|phong to|lam day|lam mong|resize")
        && (face || has("mm|cm|do|lo|mat|canh|goc|mau|chieu|duong kinh|ban kinh|do day|chi tiet|thanh ly|chan ban|kich thuoc|khoi|tam nay")
        || has_dimension(words)){
        return "edit"
    }
    "context"
}

// An open tab alone is not a reference to its geometry.
pub(super) fn refers_to_drawing(text: &str, doc: &Value, pending: bool) -> bool {
    let s = crate::features::addons::cad::normalize(text);
    let terms = "cad|mscad|step|stp|stl|ban ve|mo hinh|3d|chi tiet|cum lap|lap rap|phac thao|kich thuoc|chieu cao|chieu dai|chieu rong|do day|duong kinh|ban kinh|the tich|khoi luong|bo tron|bo goc|bo canh|vat canh|duc lo|khoan lo|khac logo|dun|mat cat|mat nay|canh nay|khoi nay|tam nay|than ly|cai ly|xuat file|sketch|fillet|chamfer|extrude|assembly|mm|cm";
    if pending && "de xuat|ve cho toi|no|hinh nay|nhu anh|tai sao|vi sao|sua di|chua duoc|xep gan"
        .split('|').any(|term| s.contains(&format!(" {term} "))) {
        return true;
    }
    let named = |name: &Value| {
        name.as_str().is_some_and(|name| {
            let key = crate::features::addons::cad::normalize(name);
            !key.trim().is_empty() && s.contains(&format!(" {} ", key.trim()))
        })
    };
    let drawing = "dang ve|dang dung hinh|vua ve|da ve gi|model nay|model hien tai|model 3d|mau nay co hinh dang|hinh dang cua mau|hinh khoi nay|phan tron nay|hinh tron nay|what am i drawing|current drawing|3d model";
    has_dimension(&s)
        || drawing.split('|').any(|term| s.contains(&format!(" {term} ")))
        || terms.split('|').any(|term| s.contains(&format!(" {term} ")))
        || named(&doc["name"])
        || ["parts", "sketches"].iter().any(|key| {
            doc[*key].as_array().into_iter().flatten().any(|item| {
                named(&item["name"]) || item["id"].as_str().is_some_and(|id| text.contains(id))
            })
        })
}
