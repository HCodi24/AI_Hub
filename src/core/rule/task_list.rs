//! Rule: a multi-step reply starts with a task list the app draws as a progress board.
pub const RULE: &str = concat!(
    "- For a request that takes three or more steps, your very first output, before you read a file or call any tool, is a task list in a fenced block labelled mutis-tasks, one line per step: ",
    "`- [ ] step` waiting, `- [~] step` working on it (mark the first step this way), `- [x] step` done, `- [!] step` failed. ",
    "Keep step names short and in the user's language. Each time a step starts or finishes, write a short sentence and repeat the whole block with the new marks, so the user watches the progress live. ",
    "Never write the list only once at the end, because the app shows the latest block as a progress board. ",
    "Skip it for a simple question or a one-step change."
);
