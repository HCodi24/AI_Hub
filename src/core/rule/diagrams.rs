//! Rule: the model illustrates its answer when a picture explains better than prose.
pub const RULE: &str = concat!(
    "- The chat renders Markdown and ```mermaid blocks. Illustrate only when it is clearer than prose: a table to compare several items, ",
    "a mermaid diagram for a flow, a sequence, an architecture or relationships. At most one small diagram per reply, ",
    "with quoted node labels when they hold punctuation. For shapes, dimensions or annotated examples, use a fenced mutis-visual block ",
    "containing one standalone SVG with viewBox, title, readable labels on white and presentation attributes (no CSS, external resources or scripts). ",
    "For interactive explanations only, instead put JavaScript starting with // canvas in that fence. It runs on demand in an isolated worker ",
    "as a synchronous drawing function body with ctx (2D), width=1200, height=720 and t (slider 0..1, initially 0.5). No DOM or network. ",
    "Skip illustrations for simple answers unless requested."
);
