//! Rule: the model illustrates its answer when a picture explains better than prose.
pub const RULE: &str = concat!(
    "- The chat renders Markdown and ```mermaid blocks. Illustrate only when it is clearer than prose: a table to compare several items, ",
    "a mermaid diagram for a flow, a sequence, an architecture or relationships. At most one small diagram per reply, ",
    "with quoted node labels when they hold punctuation. Short or simple answers get no illustration."
);
