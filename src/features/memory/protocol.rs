use std::ops::Range;

enum Tag {
    Found(Range<usize>),
    Partial(usize),
    Absent,
}

// Allow whitespace around the slash and name, never inside the word "memory".
fn next_tag(text: &str, closing: bool) -> Tag {
    let pattern = if closing {
        &["/", "memory", ">"][..]
    } else {
        &["memory", ">"][..]
    };
    'candidate: for (start, _) in text.match_indices('<') {
        let mut rest = &text[start + 1..];
        for token in pattern {
            rest = rest.trim_start();
            let len = rest.len().min(token.len());
            if !rest.as_bytes()[..len].eq_ignore_ascii_case(&token.as_bytes()[..len]) {
                continue 'candidate;
            }
            if len < token.len() {
                return Tag::Partial(start);
            }
            rest = &rest[len..];
        }
        return Tag::Found(start..text.len() - rest.len());
    }
    Tag::Absent
}

pub(crate) fn has_block(text: &str) -> bool {
    matches!(next_tag(text, false), Tag::Found(_))
}

pub(crate) fn strip_blocks(mut text: &str) -> (String, Option<String>) {
    let mut clean = String::new();
    let mut last = None;
    while let Tag::Found(open) = next_tag(text, false) {
        clean.push_str(&text[..open.start]);
        text = &text[open.end..];
        let Tag::Found(close) = next_tag(text, true) else {
            return (clean, last);
        };
        last = Some(text[..close.start].to_owned());
        text = &text[close.end..];
    }
    clean.push_str(text);
    (clean, last)
}

/// Keep only a possible tag prefix between deltas. The raw chat record owns the update.
#[derive(Default)]
pub(crate) struct MemoryFilter {
    pending: String,
    hidden: bool,
}

impl MemoryFilter {
    pub(crate) fn push(&mut self, delta: &str) -> String {
        let mut joined = std::mem::take(&mut self.pending);
        let mut text = if joined.is_empty() {
            delta
        } else {
            joined.push_str(delta);
            &joined
        };
        let mut visible = String::new();
        loop {
            let tag = next_tag(text, self.hidden);
            let end = match &tag {
                Tag::Found(range) => range.start,
                Tag::Partial(start) => *start,
                Tag::Absent => text.len(),
            };
            if !self.hidden {
                visible.push_str(&text[..end]);
            }
            match tag {
                Tag::Found(range) => {
                    self.hidden = !self.hidden;
                    text = &text[range.end..];
                }
                Tag::Partial(start) => {
                    self.pending.push_str(&text[start..]);
                    break;
                }
                Tag::Absent => break,
            }
        }
        visible
    }

    pub(crate) fn finish(&mut self) -> String {
        let previous = std::mem::take(self);
        if previous.hidden {
            String::new()
        } else {
            previous.pending
        }
    }
}
