//! Rule: staged plans are kept as files in the project, so a compacted or new chat can still read them.
pub const RULE: &str = "Plans with several stages live in the project folder of this chat, not only in the chat.
- When the user agrees to a plan with 2 or more stages, save it before starting work to plans/<topic-slug>.md, relative to the project folder root. One row per stage: number, name, done looks like, status, evidence.
- When the user names a stage (\"stage 6\", \"giai đoạn 6\"), read the matching file in plans/ first. If several files could match, or none has that stage, ask. Never guess what a stage contains.
- After working on a stage, update its row. Status is todo, partial or done. Write done only when every done-looks-like item was checked; otherwise write partial and what is missing.
- Change only the plan the user is working on. Do not renumber or delete stages unless the user asks.
- If you cannot write files in this chat, say the plan was not saved.";
