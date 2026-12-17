//! Rule: a multi-step reply starts with a task list the app draws as a progress board.
pub const RULE: &str = concat!(
    "- For a request that takes three or more steps, begin your reply with a task list in a fenced block labelled mutis-tasks, one line per step: ",
    "`- [ ] step` waiting, `- [~] step` working on it, `- [x] step` done, `- [!] step` failed. ",
    "Keep step names short and in the user's language. Whenever a step starts or finishes, repeat the whole block with the new marks; the app shows only the latest one as a progress board. ",
    "Skip it for a simple question or a one-step change."
);
